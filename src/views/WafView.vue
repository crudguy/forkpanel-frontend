<script setup lang="ts">
/**
 * WAF 控制台（统一管理入口）。
 *
 * 站点 WAF 本来就是 nginx/caddy 配置的一部分——与站点配置**同一次 apply** 下发，
 * 真正的配置项入口也在「网站 → 编辑站点」弹窗里。本页把各站的 WAF 状态与
 * **IP 访问控制**收到一屏：顶部总览 + 逐站就地编辑 + 应用；下方再有**策略模板**区，
 * 把一套 WAF + 访问控制预设存成可复用单元，批量套用到站点。
 *
 * 与后端严格对齐的语义（与 SitesView 一致，勿改）：
 * - `waf` 缺省 = 保留库中现值（不是关闭）→ 本页**总是显式下发** `waf` 段；
 * - `rate_per_sec: 0` = 不限速；`burst` 仅在限速时才有意义（不限速却带 burst
 *   会被后端 400 —— 那属于"配了但没生效"的静默失败，后端刻意拒绝）；
 * - `ip_allow` / `ip_deny`：逗号/空格分隔的 IPv4 或 CIDR；**白名单非空即白名单
 *   模式**（只放行名单内、其余拒绝），此时黑名单被忽略——UI 对二者互斥置灰；
 * - **caddy 后端不支持限速**（标准 caddy 无 rate_limit 指令，渲染时刻意忽略）：
 *   `auth.webBackend === 'caddy'` 时限速/突发输入置灰并说明，避免"配了没生效"。
 *   （IP 访问控制在 nginx 与 caddy 双端均已实装，不受此后端限制。）
 *
 * 策略模板（026）：模板 CRUD 走后端 `/api/v1/waf/templates`；**套用不做成后端端点**，
 * 由本页读取模板后经既有 `POST /sites/apply` 逐站编排（不在前端重复站点部署管线）。
 * ⚠ TplReq 的 PATCH 是**全量替换**（缺省=默认、非保留），故模板表单每次都送全字段。
 *
 * ⚠️ 停用态守恒（后端 apply.rs：`deploy = cur_row.enabled != 0`）：已停用站点
 *    apply 只更新库内规格、不下发 Web 服务器，enabled 保持 0。故停用站点照样可以
 *    编辑并应用 WAF，但界面必须如实说明「改动会保存，启用站点后才下发」。
 *    ⚠ 应用前重拉站点现值做基线比对，避免本页旧草稿覆盖站点弹窗刚保存的新值。
 */
import { ref, onMounted, onUnmounted, computed, nextTick, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, errorText, isUnsupported } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { CAP, fmtDateTime, wafProfileLabel, type Site, type UriRateRule, type WafTemplate } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import MetricCard from '@/components/MetricCard.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import WafMethodDialog from '@/components/WafMethodDialog.vue'
import HelpDrawer from '@/components/HelpDrawer.vue'
import Icon from '@/components/Icon.vue'
import HelpBtn from '@/components/HelpBtn.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import SortTh from '@/components/SortTh.vue'
import TablePager from '@/components/TablePager.vue'
import TabBar from '@/components/TabBar.vue'
import HintTip from '@/components/HintTip.vue'
import { toast } from '@/composables/useToast'
import { useAsync } from '@/composables/useAsync'
import { PAGE_SIZE_ALL, useTableControls, type SortColumn } from '@/composables/useTableControls'
import { ALL_PAGES_MAX_ROWS } from '@/composables/fetchAllPages'
// WAF 段 / apply 体 / 草稿比对的纯逻辑在 .ts 里（SFC 内 vitest 收不到）
import {
  normIp, showIps, toDraft, draftDirty, siteBase, draftWafSeg, templateWafSeg,
  applyBody, kindLabel, hasConflict, normalizeUriRules, validateUriRulesInput,
  type Draft,
} from '@/composables/siteWaf'
import { wafSummaryCards } from '@/composables/wafPresentation'
import { useWafEvents } from '@/composables/useWafEvents'
import { useWafAlert } from '@/composables/useWafAlert'
import { useWafTemplates } from '@/composables/useWafTemplates'
import { matchFields } from '@/composables/listSearch'


const auth = useAuthStore()
const route = useRoute()

// 页签：站点防护是日常配置入口（默认签）；模板与日志是低频巡检，独立成签后不再
// 夹在长表之间。v-show 保状态：未应用的站点草稿、模板表单、日志筛选切回都还在。
type WafTab = 'sites' | 'templates' | 'events'
const tab = ref<WafTab>('sites')
const WAF_TABS: { value: WafTab; label: string; icon: string }[] = [
  { value: 'sites', label: '站点防护', icon: 'shield' },
  { value: 'templates', label: '策略模板', icon: 'list' },
  { value: 'events', label: '日志与告警', icon: 'bell' },
]
function setTab(v: string) { tab.value = v as WafTab }

const sites = ref<Site[]>([])
/** 站点表本地检索：站点名 / 域名与「网站」页同口径，按草稿值排序与搜索互不干扰 */
const q = ref('')
const filteredSites = computed(() => sites.value.filter(s =>
  matchFields(q.value, [s.name, ...(s.domains ?? [])])))
/** 从 ?site=<name> 定位到的站点行：编辑弹窗跳过来时高亮并滚到视野内 */
const focusSiteId = ref<number | null>(null)
const drafts = ref<Record<number, Draft>>({})
const templates = ref<WafTemplate[]>([])
const { error, loading, run } = useAsync()
const busyId = ref<number | null>(null)

// ── 表头排序 + 分页（项目规范：统一走共享 useTableControls）──
// 站点表比较的是**草稿值**（drafts[s.id]）而不是 site.*：表格里显示/可改的就是草稿，
// 按库内旧值排序会出现「看着开启、却排在关闭组里」。档位/限速同理。
const siteWafSortCols: SortColumn<Site>[] = [
  { key: 'name', dir: 'asc', compare: (a, b) => a.name.localeCompare(b.name) },
  { key: 'dom', dir: 'asc', compare: (a, b) => a.domains.join(', ').localeCompare(b.domains.join(', ')) },
  { key: 'kind', dir: 'asc', compare: (a, b) => kindLabel(a.kind).localeCompare(kindLabel(b.kind)) },
  { key: 'on', dir: 'asc', compare: (a, b) => Number(!!drafts.value[a.id]?.on) - Number(!!drafts.value[b.id]?.on) },
  { key: 'profile', dir: 'asc', compare: (a, b) => wafProfileLabel(drafts.value[a.id]?.profile ?? '').localeCompare(wafProfileLabel(drafts.value[b.id]?.profile ?? '')) },
  { key: 'rate', dir: 'desc', compare: (a, b) => (drafts.value[a.id]?.rate ?? 0) - (drafts.value[b.id]?.rate ?? 0) },
  { key: 'burst', dir: 'desc', compare: (a, b) => (drafts.value[a.id]?.burst ?? 0) - (drafts.value[b.id]?.burst ?? 0) },
  { key: 'conn', dir: 'desc', compare: (a, b) => (drafts.value[a.id]?.conn ?? 0) - (drafts.value[b.id]?.conn ?? 0) },
  { key: 'ip', dir: 'asc', compare: (a, b) => (drafts.value[a.id]?.ipAllow.trim() ? '1' : '0').localeCompare(drafts.value[b.id]?.ipAllow.trim() ? '1' : '0') },
]
const {
  size: siteSize, page: sitePage, pageCount: sitePageCount, pageRows: sitePageRows, total: siteTotal,
  sortDir: siteSortDir, toggleSort: toggleSiteSort, changeSize: changeSiteSize,
  gotoPage: gotoSitePage, isSorted: isSiteSorted,
} = useTableControls<Site>({
  rows: filteredSites, defaultSize: 100, defaultSort: { key: 'name', dir: 'asc' },
  columns: siteWafSortCols, persistKey: 'waf.sites',
})
/** 改搜索词回第一页 */
watch(q, () => { sitePage.value = 1 })

// 模板表：名称/档位/限速/突发/IP 白/IP 黑
const tplSortCols: SortColumn<WafTemplate>[] = [
  { key: 'name', dir: 'asc', compare: (a, b) => a.name.localeCompare(b.name) },
  { key: 'profile', dir: 'asc', compare: (a, b) => wafProfileLabel(a.waf_profile).localeCompare(wafProfileLabel(b.waf_profile)) },
  { key: 'rate', dir: 'desc', compare: (a, b) => (a.rate_per_sec ?? 0) - (b.rate_per_sec ?? 0) },
  { key: 'burst', dir: 'desc', compare: (a, b) => (a.burst ?? 0) - (b.burst ?? 0) },
  { key: 'conn', dir: 'desc', compare: (a, b) => (a.conn_max ?? 0) - (b.conn_max ?? 0) },
  { key: 'ipa', dir: 'asc', compare: (a, b) => showIps(a.ip_allow ?? []).localeCompare(showIps(b.ip_allow ?? [])) },
  { key: 'ipd', dir: 'asc', compare: (a, b) => (a.ip_deny ?? []).join(', ').localeCompare((b.ip_deny ?? []).join(', ')) },
]
const {
  size: tplSize, page: tplPage, pageCount: tplPageCount, pageRows: tplPageRows, total: tplTotal,
  sortDir: tplSortDir, toggleSort: toggleTplSort, changeSize: changeTplSize,
  gotoPage: gotoTplPage, isSorted: isTplSorted,
} = useTableControls<WafTemplate>({
  rows: templates, defaultSize: 100, defaultSort: { key: 'name', dir: 'asc' },
  columns: tplSortCols, persistKey: 'waf.templates',
})
/** 帮助抽屉（A6）：页面头部「?」打开，承载 WAF 完整约束说明 */
const helpOpen = ref(false)

const canManage = computed(() => auth.can('site.manage'))
const webSupported = computed(() => auth.supported(CAP.WEBSERVER_MANAGE))
// 下发 WAF 就是下发 Web 服务器配置 → 与 SitesView 的 canApply 同款门控
const canApply = computed(() => webSupported.value && canManage.value)
/** caddy 后端：IP 名单双端都实装，但**限速被有意忽略**（标准 caddy 无 rate_limit） */
const isCaddy = computed(() => auth.webBackend === 'caddy')

// normIp（提交口径）/ toDraft 已抽到 composables/siteWaf.ts。
// ⚠ 站点表单 useSiteForm.ts 与本页面共用同一个 normIp——两页提交的是同一个后端
//   ip_allow/ip_deny 字段，各写一份必然漂移（改了口径会有一处漏改）。

// ── 离开守卫（P2-4）：草稿未应用时切走要提醒，避免静默丢失 ──────────────
// 声明必须**在 load() 之前**：load 的末行会复位 leaveBlock，晚声明会落进
// TDZ 抛 ReferenceError（onMounted 首次 load 即触发）。
/** 未应用的站点总数（含 IP 访问控制）。 */
const dirtyCount = computed(() => sites.value.filter((s) => dirty(s)).length)
/**
 * 离开开关：只拦「带未应用改动切走」的那一次，不反复打扰。
 * 置位＝dirtyCount 从 0 变非 0（用户刚改了草稿）；复位＝load()（应用成功 /
 * 站点重载后草稿被重置成生效值）。beforeunload 只能在浏览器原生弹窗提示，
 * 路由级拦截会打断 v-show 保状态，故文案保持简短。
 */
const leaveBlock = ref(false)

/** 暴露给行为测试：验证「改草稿 → 置位 / load → 复位 / 干净时不挡」的守卫语义。 */
defineExpose({ getDirtyCount: () => dirtyCount.value, isLeaveBlock: () => leaveBlock.value })

async function load(silent = false) {
  await run(async () => {
    // 站点与模板一并加载：模板 CRUD/套用都在本页，统一 error/loading 通道
    const [s, t] = await Promise.all([
      api.get<Site[]>(API.sites.list()),
      api.get<WafTemplate[]>(API.waf.templates.list()),
    ])
    sites.value = s ?? []
    templates.value = t ?? []
    // 每次加载都重置草稿：下拉/输入是"当前生效值"的镜像，不留上次未应用的脏值
    drafts.value = Object.fromEntries((s ?? []).map(x => [x.id, toDraft(x)]))
    // 重新加载后草稿回到「当前生效值」，未改动集合清空——离开守卫据此不挡
    leaveBlock.value = false
  }, undefined, { silent })
}

/** 是否有未应用的改动（含 IP 访问控制）。
 *  三条判定语义——IP 比较前先归一、关闭时不比 profile/rate/burst、草稿缺失判不脏——
 *  都在 composables/siteWaf.ts 的 draftDirty 里（那里才有测试盯着）；
 *  本函数只负责**取该站的草稿**（读 reactive 状态属于视图职责）。 */
function dirty(s: Site): boolean {
  return draftDirty(s, drafts.value[s.id])
}

/** 用户改了草稿（dirtyCount 0 → 非 0）即置位：关页 / 切走时 beforeunload 提醒。 */
watch(dirtyCount, (n, prev) => {
  if (n > 0 && (prev ?? 0) === 0) leaveBlock.value = true
})

function onBeforeUnload(e: BeforeUnloadEvent) {
  if (!leaveBlock.value || dirtyCount.value === 0) return
  e.preventDefault()
  e.returnValue = ''
}
onMounted(() => { window.addEventListener('beforeunload', onBeforeUnload) })
onUnmounted(() => { window.removeEventListener('beforeunload', onBeforeUnload) })

/** ?site=<name>（站点编辑弹窗入口）：load 之后才有站点可匹配，故由 watch(sites) 触发。 */
async function focusFromQuery() {
  const name = typeof route.query.site === 'string' ? route.query.site.trim() : ''
  const hit = name ? sites.value.find(s => s.name === name) : undefined
  focusSiteId.value = hit?.id ?? null
  // 只有带 ?site= 的深链才切签；无该参数时不得动页签——否则任何一次站点重载
  // （刷新 / 应用后回填）都会把正在看「策略模板」「日志与告警」的用户弹回站点签。
  if (!name) return
  tab.value = 'sites'   // 目标行在站点签，先切签再滚
  if (!hit) return
  await nextTick()
  document.querySelector('.row-focus')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}
watch(sites, () => { void focusFromQuery() })

/**
 * 应用前重拉站点现值做基线比对：本页持有的是上次 load 的快照，站点编辑弹窗
 * 若在期间保存过，直接 POST apply 会把新值覆盖回旧值。三条 apply 路径都过这里。
 * 重拉失败不能静默放行——错误落到页面级错误条，由用户决定是否重试。
 */
async function assertFresh(targets: Site[]): Promise<boolean> {
  if (!targets.length) return true
  let latest: Site[]
  try {
    latest = (await api.get<Site[]>(API.sites.list())) ?? []
  } catch (e) {
    error.value = `无法校验站点现值：${errorText(e)}`
    return false
  }
  const byName = new Map(latest.map(s => [s.name, s]))
  const stale = targets.filter(s => hasConflict(s, byName.get(s.name)))
  if (stale.length) {
    error.value = `${stale.map(s => s.name).join('、')} 的配置已在别处更新，请刷新后再应用`
    return false
  }
  return true
}

/**
 * 顶部总览指标（与 SecurityView 的 summaryCards 同范式：computed 出卡片 props 数组）。
 * 统计算法在 `wafPresentation.ts` 里，与本页的站点页共用同一出处。
 */
const summaryCards = computed(() => wafSummaryCards(sites.value, isCaddy.value))

// siteBase / applyBody / applyTemplateBody / draftWafSeg / templateWafSeg 已抽到
// composables/siteWaf.ts：逐站应用与模板套用**共用同一出处**，才不会漏传
// upstreams / fpm（漏传会把反代或 PHP 站的后端地址清空）。

async function applyWaf(s: Site) {
  const d = drafts.value[s.id]; if (!d) return
  if (!await assertFresh([s])) return
  busyId.value = s.id; error.value = ''
  try {
    await api.post(API.sites.apply(), applyBody(s, d))
    toast(d.on ? `已为 ${s.name} 应用 WAF（${wafProfileLabel(d.profile)}）` : `已关闭 ${s.name} 的 WAF`)
    await load()
  } catch (e) {
    if (isUnsupported(e)) toast('当前环境未接入 Web 服务器，无法应用配置', 'warn')
    else error.value = errorText(e)
  } finally { busyId.value = null }
}

/** 「应用全部」的目标：有改动且当前环境可应用的站点（停用站点同样保存规格）。 */
const pending = computed(() =>
  sites.value.filter((s) => canApply.value && dirty(s)))
/** 其中已停用的站点数：改动只入库、不下发，如实计数避免用户以为已生效。 */
const stoppedPending = computed(() =>
  sites.value.filter((s) => s.enabled === false && dirty(s)).length)
const batchBusy = ref(false)

/** 批量变更预演：逐站调用只读端点，展示「将写哪个文件 / 计划动作」，不落盘不写库。 */
interface WafDryRun {
  name: string
  target: string
  domains_after: string[]
  actions: { write_conf: boolean; delete_stale: string[]; reload_planned: boolean; backup_manual: boolean; htpasswd_write: boolean }
  warnings: string[]
  validated: boolean
}
const batchPreview = ref<WafDryRun[]>([])
const batchPreviewErr = ref('')
const batchPreviewBusy = ref(false)
async function previewAll() {
  const targets = pending.value.slice()
  if (!targets.length) return
  batchPreview.value = []; batchPreviewErr.value = ''; batchPreviewBusy.value = true
  try {
    for (const s of targets) {
      const d = drafts.value[s.id]; if (!d) continue
      try {
        batchPreview.value.push(await api.post<WafDryRun>(API.sites.applyDryRun(), applyBody(s, d)))
      } catch (e) {
        batchPreviewErr.value += `${s.name}：${errorText(e)}；`
      }
    }
    // 跨站冲突（同名 map / 重复 server_name）单站预演无法预测，必须原样警告。
    if (batchPreview.value.length > 1) {
      batchPreview.value = batchPreview.value.map(r => ({
        ...r,
        warnings: [...r.warnings, '批量下发无法预演跨站点冲突（同名 WAF map / 重复 server_name），只能在真实 reload 后确认'],
      }))
    }
  } finally { batchPreviewBusy.value = false }
}

/**
 * 逐个下发。刻意**不**复用 applyWaf：它每次成功都 `await load()`，而 load 会把
 * 草稿重置成刚落库的值——循环到第二个站点时 drafts 已被换掉，后面的改动会丢失。
 * 故批量走一条不重置草稿的路径，全部跑完再统一 load 一次。
 */
async function applyAll() {
  const targets = pending.value.slice()
  if (!targets.length) return
  if (!await assertFresh(targets)) return
  batchBusy.value = true; error.value = ''
  let ok = 0
  try {
    for (const s of targets) {
      const d = drafts.value[s.id]; if (!d) continue
      try {
        await api.post(API.sites.apply(), applyBody(s, d))
        ok++
      } catch (e) {
        // 一个失败即停：多半是环境/权限类问题，继续跑只会把后面站点也刷成同样的错
        if (isUnsupported(e)) toast('当前环境未接入 Web 服务器，无法应用配置', 'warn')
        // 写失败必须留在页面上：随后的静默刷新会把 error 清掉
        else toast(`${s.name} 下发失败：${errorText(e)}`, 'err')
        break
      }
    }
    if (ok) toast(`已应用 ${ok} 个站点的 WAF 配置`)
  } finally { batchBusy.value = false; await load(true) }
}


/** 逐站应用的门控提示：停用站点可保存规格，但不会下发到 Web 服务器。 */
function applyHint(s: Site): string {
  if (!canApply.value) return webSupported.value ? '无 site.manage 权限' : '当前环境未接入 Web 服务器'
  if (!s.enabled) return '站点已停用：改动会保存，启用站点后才下发'
  return ''
}

// ── 按 URI 路径的细粒度限速（第一波④，048）：逐站草稿规则编辑 ──
// 表格列宽已按控件实宽定死（见下方 col.w-wf*），不再加列；路径规则经「CC 限速」格
// 下的小按钮打开弹窗编辑，保存回草稿、随「应用」一起下发（uri_rate_rules 恒下发）。
const urSiteId = ref<number | null>(null)
const urRows = ref<UriRateRule[]>([])
const urError = ref('')
const urName = computed(() => sites.value.find(s => s.id === urSiteId.value)?.name ?? '')
const urOpen = computed(() => urSiteId.value !== null)
function openUriRules(s: Site) {
  urSiteId.value = s.id
  urRows.value = normalizeUriRules(drafts.value[s.id]?.uriRules).map(r => ({ ...r }))
  urError.value = ''
}
function closeUriRules() { urSiteId.value = null }
function addUriRow() { urRows.value.push({ prefix: '', rate_per_sec: 10, burst: 0 }) }
function delUriRow(i: number) { urRows.value.splice(i, 1) }
function saveUriRules() {
  const err = validateUriRulesInput(urRows.value)
  if (err) { urError.value = err; return }
  const d = urSiteId.value != null ? drafts.value[urSiteId.value] : undefined
  if (d) d.uriRules = normalizeUriRules(urRows.value)
  closeUriRules()
}

// ── 空闲连接超时（第一波⑤，049）：逐站草稿编辑，与路径规则同款「格下小按钮 + 弹窗」 ──
// 同样不加列；保存回草稿、随「应用」恒下发（conn_idle_timeout，0 也发，确保可清空）。
const idleSiteId = ref<number | null>(null)
const idleSec = ref<number>(0)
const idleError = ref('')
const idleName = computed(() => sites.value.find(s => s.id === idleSiteId.value)?.name ?? '')
const idleOpen = computed(() => idleSiteId.value !== null)
function openIdle(s: Site) {
  idleSiteId.value = s.id
  idleSec.value = drafts.value[s.id]?.connIdle ?? 0
  idleError.value = ''
}
function closeIdle() { idleSiteId.value = null }
function saveIdle() {
  const n = idleSec.value
  if (!Number.isInteger(n) || n < 0 || n > 300) {
    idleError.value = '空闲连接超时需在 0 ~ 300 秒之间（0 = 不覆盖，沿用默认 75s）'
    return
  }
  const d = idleSiteId.value != null ? drafts.value[idleSiteId.value] : undefined
  if (d) d.connIdle = n
  closeIdle()
}

// ── 方法白名单（第一波⑦，050）：逐站草稿编辑 ──
// 基础档也能配：想收紧请求方法时不必切到误杀率更高的严格档。
// 全不选 = 清空（回到档位默认：严格档 7 方法 / 基础档不限制）。
// 勾选状态与弹窗行为在 WafMethodDialog 内，这里只做「打开哪个站 / 保存回草稿」的接线。
const mSiteId = ref<number | null>(null)
const mName = computed(() => sites.value.find(s => s.id === mSiteId.value)?.name ?? '')
const mSelected = computed(() =>
  mSiteId.value != null ? drafts.value[mSiteId.value]?.methodAllow ?? [] : [])
const mOpen = computed(() => mSiteId.value !== null)
function openMethods(s: Site) { mSiteId.value = s.id }
function closeMethods() { mSiteId.value = null }
function saveMethods(methods: string[]) {
  const d = mSiteId.value != null ? drafts.value[mSiteId.value] : undefined
  if (d) d.methodAllow = methods
  closeMethods()
}

// ─────────────────────────── 策略模板（026） ───────────────────────────
// 模板 CRUD / 套用的表单、弹窗与提交动作都在 useWafTemplates；
// 视图只保留模板与这一处接线：assertFresh / reload 由本页注入（与逐站应用共用）。
const {
  tplModalOpen, editingTplId, tplForm, tplSaving, tplError, tplNameErr, tplBox,
  closeTpl, openCreateTpl, openEditTpl, saveTpl,
  delTpl, doDelTpl,
  applyTpl, applyPicks, applyBusy, applyBox, closeApply, applyHasDisabled,
  openApplyTpl, togglePick, doApplyTpl,
} = useWafTemplates({ sites, canApply, error, assertFresh, reload: load })

// ─────────────────────────── 威胁日志 / 拦截事件（027） ───────────────────────────
// ── 日志与告警：状态在 composable 里，本页只做接线 ──
// 事件无总数（末页靠取满判断）、筛选变化回第 1 页、未知规则原样透出等口径见
// `useWafEvents.ts`；告警默认值与保存字段见 `useWafAlert.ts`。
const {
  events, filters: evtFilters, loading: evtLoading, error: evtError,
  hasMore: evtHasMore, allTruncated: evtAllTruncated, size: evtSize, page: evtPage,
  threatLogTip, sitesWithoutLog, loadEvents, changeSize: changeEvtSize, gotoPage: gotoEvtPage,
  evtStatusLabel, evtRuleLabel,
} = useWafEvents(sites)
const {
  cfg: alertCfg, loading: alertLoading, saving: alertSaving,
  error: alertError, loadAlert, saveAlert,
} = useWafAlert()

onMounted(() => { void load(); void loadEvents(); void loadAlert() })
</script>

<template>
  <div class="view list-fill">
    <p v-if="error" class="err-bar" role="alert">
      <Icon name="alert" :size="15" class="ic" /><span>{{ error }}</span>
      <button class="btn-ghost btn-sm err-retry" type="button" @click="load()">重试</button>
    </p>

    <div class="tabs-row"><TabBar :tabs="WAF_TABS" :model-value="tab" @change="setTab" /></div>

    <div class="tab-pane" v-show="tab === 'sites'">
    <!-- 首屏必须先给骨架：请求还在飞就渲染「暂无…」会让"没有"和"没加载出来"长得一样 -->
    <div v-if="loading && !sites.length" class="skeleton box" />
    <EmptyState v-else-if="!sites.length && !error" title="暂无站点"
      hint="先在「网站」建站，再回来统一配置 WAF 与访问控制">
      <template #cta>
        <RouterLink class="btn-primary" to="/sites">去建站</RouterLink>
      </template>
    </EmptyState>

    <template v-else-if="sites.length">
      <!-- 总览指标：WAF 覆盖 / 档位 / 限速 / 访问控制，一屏看清全站防护态势 -->
      <div class="grid cols-4">
        <MetricCard v-for="c in summaryCards" :key="c.label" v-bind="c" />
      </div>

      <div class="card flush toolbar-card list-card">
        <div class="card-toolbar">
          <span class="count">
            <template v-if="q.trim()">找到 {{ filteredSites.length }} / 共 {{ sites.length }} 个站点</template>
            <template v-else>共 {{ sites.length }} 个站点</template>
          </span>
          <span class="spacer" />
          <input v-model="q" class="filter" type="search" autocomplete="off" placeholder="搜索站点 / 域名…"
            aria-label="搜索 WAF 站点" />
          <button v-if="q" class="btn-ghost btn-sm" type="button" title="清空搜索" @click="q = ''">清空</button>
          <HelpBtn title="WAF 说明" aria-label="WAF 说明" :expanded="helpOpen" @click="helpOpen = true" />
          <!-- 停用站点的改动只入库不下发：如实计数，别让用户以为已经生效 -->
          <span v-if="stoppedPending" class="dim tiny"
            :title="`${stoppedPending} 个站点已停用：改动会保存，启用站点后才下发`">
            · {{ stoppedPending }} 项待启用后下发
          </span>
          <RefreshBtn :disabled="batchBusy" sm @click="load()" />
          <!-- 预演与应用全部共用同一批 pending 和同一份 applyBody，避免预览/实做漂移 -->
          <button class="btn-ghost btn-sm" :disabled="!pending.length || batchBusy || batchPreviewBusy"
            :title="pending.length ? '只读展示将要改哪些配置，不落盘不写库' : '暂无待下发的改动'"
            @click="previewAll">
            {{ batchPreviewBusy ? '预演中…' : '预演影响' }}
          </button>
          <!-- 批量下发：改了多个站点时省去逐个点「应用」 -->
          <button class="btn-primary" :disabled="!pending.length || batchBusy" @click="applyAll"
            :title="pending.length ? `一次下发这 ${pending.length} 个站点的改动` : '暂无待下发的改动'">
            <Icon name="check" :size="15" /> 应用全部{{ pending.length ? `（${pending.length}）` : '' }}
          </button>
        </div>
        <div v-if="batchPreview.length || batchPreviewErr" class="waf-preview">
          <div class="waf-preview-head">变更预演 · 共 {{ batchPreview.length }} 站<span class="badge badge-warn">未做语法校验</span></div>
          <p v-if="batchPreviewErr" class="err-bar" role="alert">{{ batchPreviewErr }}</p>
          <div v-for="r in batchPreview" :key="r.name" class="waf-preview-row">
            <b class="mono">{{ r.name }}</b>
            <code>{{ r.target }}</code>
            <span class="badge" :class="r.actions.write_conf ? 'badge-primary' : ''">{{ r.actions.write_conf ? '将写配置' : '配置不动' }}</span>
            <span v-if="r.actions.reload_planned" class="badge badge-warn">计划 reload</span>
            <span v-if="r.actions.delete_stale.length" class="badge badge-danger">删旧配置</span>
            <span v-if="r.validated === true" class="badge badge-danger">预演不应声称已校验</span>
            <ul><li v-for="(w, i) in r.warnings" :key="i">{{ w }}</li></ul>
          </div>
        </div>
        <!-- 横滚只发生在表格上：卡片已改 overflow:hidden，否则窄屏横滚会把工具条一起带走 -->
        <div class="t-scroll">
        <table class="fixed" aria-label="站点 WAF 与访问控制配置" v-table-nav>
          <colgroup>
            <col class="w-wfname" /><col class="w-wfdom" /><col class="w-wfkind" /><col class="w-wfon" /><col class="w-wfprof" /><col class="w-wfrate" /><col class="w-wfburst" /><col class="w-wfconn" /><col class="w-wfip" /><col class="w-wfacts" />
          </colgroup>
          <thead>
            <tr>
              <SortTh label="站点" :active="isSiteSorted('name')" :dir="siteSortDir" @sort="toggleSiteSort('name')" />
              <SortTh label="域名" :active="isSiteSorted('dom')" :dir="siteSortDir" @sort="toggleSiteSort('dom')" />
              <SortTh class="col-opt" label="类型" :active="isSiteSorted('kind')" :dir="siteSortDir" @sort="toggleSiteSort('kind')" />
              <SortTh label="WAF" :active="isSiteSorted('on')" :dir="siteSortDir" @sort="toggleSiteSort('on')" />
              <SortTh label="档位" :active="isSiteSorted('profile')" :dir="siteSortDir" @sort="toggleSiteSort('profile')" />
              <SortTh label="CC 限速" hint="每 IP 每秒请求数上限；0 = 不限速。超限请求返回 429。与突发桶配合：突发桶允许短时瞬时超出该速率。"
                :active="isSiteSorted('rate')" :dir="siteSortDir" @sort="toggleSiteSort('rate')" />
              <SortTh class="col-opt" label="突发桶" :active="isSiteSorted('burst')" :dir="siteSortDir" @sort="toggleSiteSort('burst')" />
              <SortTh class="col-opt" label="连接数" :active="isSiteSorted('conn')" :dir="siteSortDir" @sort="toggleSiteSort('conn')" />
              <SortTh class="col-opt" label="访问控制" :active="isSiteSorted('ip')" :dir="siteSortDir" @sort="toggleSiteSort('ip')" />
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in sitePageRows" :key="s.id" :class="{ 'row-focus': focusSiteId === s.id }">
              <td class="ellipsis" :title="s.name">{{ s.name }}</td>
              <td class="mono dim ellipsis" :title="s.domains.join(', ')">{{ s.domains.join(', ') }}</td>
              <td class="col-opt">{{ kindLabel(s.kind) }}</td>
              <td>
                <input type="checkbox" v-model="drafts[s.id].on" :aria-label="`${s.name} 启用 WAF`"
                  :disabled="!canApply" :title="applyHint(s)" />
              </td>
              <td class="prof-cell" :class="{ 'is-observe': drafts[s.id].on && drafts[s.id].observe }">
                <select v-if="drafts[s.id].on" v-model="drafts[s.id].profile" :aria-label="`${s.name} 防护档位`"
                  :disabled="!canApply">
                  <option value="basic">基础</option>
                  <option value="strict">严格</option>
                </select>
                <!-- 观察模式标记：只读展示当前档位的生效方式（拦截 / 只记日志）。
                     不在这里改——切换观察模式要配合看威胁日志，入口在站点弹窗。 -->
                <span v-if="drafts[s.id].on && drafts[s.id].observe" class="badge badge-warn"
                  :title="`${s.name} 处于观察模式：命中只记入威胁日志，不返回 403`">观察</span>
                <span v-else-if="!drafts[s.id].on" class="dim">—</span>
                <!-- 方法白名单（050）：不另加列，挂在档位格下（基础档也可配），随「应用」一起下发 -->
                <button v-if="drafts[s.id].on" type="button" class="ur-link"
                  :aria-label="`${s.name} 方法白名单`" :disabled="!canApply"
                  :title="drafts[s.id].methodAllow.length ? `仅放行 ${drafts[s.id].methodAllow.join(' / ')}，其余方法返回 405` : '设置方法白名单（基础档未配置 = 不限制；严格档未配置 = 默认 7 方法）'"
                  @click="openMethods(s)">
                  方法{{ drafts[s.id].methodAllow.length ? ` ${drafts[s.id].methodAllow.length}` : ' +' }}
                </button>
              </td>
              <td>
                <input v-if="drafts[s.id].on && !isCaddy" v-model.number="drafts[s.id].rate"
                  type="number" min="0" max="1000" class="num" :aria-label="`${s.name} CC 限速（每秒请求数）`"
                  :title="`每 IP 每秒请求上限；0 = 不限速。超限返回 429`"
                  :disabled="!canApply" />
                <span v-else-if="drafts[s.id].on && isCaddy" class="dim tiny" title="标准 caddy 无 rate_limit 指令，限速在 caddy 后端被忽略">不支持</span>
                <span v-else class="dim">—</span>
                <!-- 按路径细粒度限速（048）：不另加列，挂在限速格下，随「应用」一起下发 -->
                <button v-if="drafts[s.id].on && !isCaddy" type="button" class="ur-link"
                  :aria-label="`${s.name} 按路径限速`" :disabled="!canApply"
                  :title="drafts[s.id].uriRules.length ? `已配 ${drafts[s.id].uriRules.length} 条路径限速规则` : '按 URI 路径单独设置限速'"
                  @click="openUriRules(s)">
                  路径{{ drafts[s.id].uriRules.length ? ` ${drafts[s.id].uriRules.length}` : ' +' }}
                </button>
              </td>
              <td class="col-opt">
                <input v-if="drafts[s.id].on && !isCaddy" v-model.number="drafts[s.id].burst"
                  type="number" min="0" max="10000" class="num" :aria-label="`${s.name} 突发桶`"
                  :disabled="!canApply || !drafts[s.id].rate"
                  :title="drafts[s.id].rate > 0 ? '0 = 由后端按 rate×2 计算' : '需先启用限速'" />
                <span v-else-if="drafts[s.id].on && isCaddy" class="dim">—</span>
                <span v-else class="dim">—</span>
              </td>
              <td class="col-opt">
                <input v-if="drafts[s.id].on && !isCaddy" v-model.number="drafts[s.id].conn"
                  type="number" min="0" max="10000" class="num" :aria-label="`${s.name} 并发连接数上限`"
                  :disabled="!canApply" title="每 IP 同时存活的连接数上限；0 = 不限（与限速正交）" />
                <span v-else-if="drafts[s.id].on && isCaddy" class="dim">—</span>
                <span v-else class="dim">—</span>
                <!-- 空闲连接超时（049）：不另加列，挂在连接数格下，随「应用」一起下发 -->
                <button v-if="drafts[s.id].on && !isCaddy" type="button" class="ur-link idle-link"
                  :aria-label="`${s.name} 空闲连接超时`" :disabled="!canApply"
                  :title="drafts[s.id].connIdle ? `已设空闲连接超时 ${drafts[s.id].connIdle} 秒` : '设置空闲连接超时（秒，0 = 不覆盖；防慢速长连接占用 worker）'"
                  @click="openIdle(s)">
                  超时{{ drafts[s.id].connIdle ? ` ${drafts[s.id].connIdle}` : ' +' }}
                </button>
              </td>
              <td class="col-opt ip-cell">
                <input class="ip" v-model="drafts[s.id].ipAllow" placeholder="白名单" spellcheck="false"
                  :aria-label="`${s.name} IP 白名单`"
                  :title="'IP 白名单（单 IP 或 CIDR，逗号/空格分隔）。非空即只放行名单内、其余拒绝'"
                  :disabled="!canApply || !!drafts[s.id].ipDeny.trim()" />
                <input class="ip" v-model="drafts[s.id].ipDeny" placeholder="黑名单" spellcheck="false"
                  :class="{ dim: !!drafts[s.id].ipAllow.trim() }"
                  :aria-label="`${s.name} IP 黑名单`"
                  :title="drafts[s.id].ipAllow.trim() ? '白名单优先：已启用白名单，黑名单被忽略' : 'IP 黑名单（单 IP 或 CIDR，逗号/空格分隔）'"
                  :disabled="!canApply || !!drafts[s.id].ipAllow.trim()" />
              </td>
              <td class="col-actions">
                <button class="btn-primary" :disabled="!canApply || !dirty(s) || busyId === s.id || batchBusy"
                  :title="applyHint(s) || (dirty(s) ? '' : '无改动')" @click="applyWaf(s)">
                  {{ busyId === s.id ? '应用中…' : '应用' }}
                </button>
              </td>
            </tr>
            <tr v-if="!sitePageRows.length"><td colspan="9">
              <EmptyState :title="`没有匹配「${q.trim()}」的站点`"
                hint="换个关键词，或清空搜索查看全部站点。">
                <template #cta>
                  <button class="btn-ghost" type="button" @click="q = ''">清空搜索</button>
                </template>
              </EmptyState>
            </td></tr>
          </tbody>
        </table>
        </div>
        <TablePager :total="siteTotal" :page="sitePage" :size="siteSize" :page-count="sitePageCount"
          @update:page="gotoSitePage" @update:size="changeSiteSize" />
      </div>
    </template>
      </div><!-- /站点防护签 -->

      <div class="tab-pane" v-show="tab === 'templates'">
    <!-- 策略模板（026）：与站点解耦的 WAF+访问控制预设，可套用到站点。
         与 Sites/Apps 同构：有模板才渲染工具栏卡；无模板走视图级空态（#cta 提供新建入口） -->
    <div v-if="templates.length" class="card flush toolbar-card list-card">
      <div class="card-toolbar">
        <Icon name="list" :size="15" class="sec-ico" />
        <span class="sec-title">策略模板</span>
        <span class="count">共 {{ templates.length }} 个</span>
        <span class="spacer" />
        <RefreshBtn :disabled="loading" sm @click="load()" />
        <button v-if="canManage" class="btn-primary" @click="openCreateTpl">
          <Icon name="plus" :size="14" /> 新建模板
        </button>
      </div>
      <div class="t-scroll">
        <table class="fixed" aria-label="WAF 策略模板" v-table-nav>
          <colgroup>
            <col class="w-tname" /><col class="w-tprof" /><col class="w-trate" /><col class="w-tburst" /><col class="w-tconn" /><col class="w-tipa" /><col class="w-tipd" /><col class="w-tacts" />
          </colgroup>
          <thead>
            <tr>
              <SortTh label="名称" :active="isTplSorted('name')" :dir="tplSortDir" @sort="toggleTplSort('name')" />
              <SortTh label="档位" :active="isTplSorted('profile')" :dir="tplSortDir" @sort="toggleTplSort('profile')" />
              <SortTh label="CC 限速" :active="isTplSorted('rate')" :dir="tplSortDir" @sort="toggleTplSort('rate')" />
              <SortTh class="col-opt" label="突发桶" :active="isTplSorted('burst')" :dir="tplSortDir" @sort="toggleTplSort('burst')" />
              <SortTh class="col-opt" label="连接数" :active="isTplSorted('conn')" :dir="tplSortDir" @sort="toggleTplSort('conn')" />
              <SortTh class="col-opt" label="IP 白" :active="isTplSorted('ipa')" :dir="tplSortDir" @sort="toggleTplSort('ipa')" />
              <SortTh class="col-opt" label="IP 黑" :active="isTplSorted('ipd')" :dir="tplSortDir" @sort="toggleTplSort('ipd')" />
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="t in tplPageRows" :key="t.id">
              <td class="ellipsis" :title="t.name">{{ t.name }}</td>
              <td>{{ wafProfileLabel(t.waf_profile) }}</td>
              <td class="num">{{ t.rate_per_sec || '不限速' }}</td>
              <td class="num col-opt">{{ t.rate_per_sec ? (t.burst || 'rate×2') : '—' }}</td>
              <td class="num col-opt">{{ t.conn_max ? t.conn_max : '—' }}</td>
              <td class="mono dim ellipsis col-opt" :title="showIps(t.ip_allow ?? [])">
                {{ (t.ip_allow ?? []).length ? showIps(t.ip_allow ?? []) : '—' }}
              </td>
              <td class="mono dim ellipsis col-opt" :title="(t.ip_deny ?? []).join(', ')">
                {{ (t.ip_deny ?? []).length ? (t.ip_deny ?? []).join(', ') : '—' }}
              </td>
              <td class="col-actions">
                <button class="btn-ghost btn-sm" :disabled="!canApply || !sites.length" :title="canApply ? '套用到站点' : '无 site.manage 权限或 Web 服务器不可用'" @click="openApplyTpl(t)">套用</button>
                <button v-if="canManage" class="btn-ghost btn-sm" @click="openEditTpl(t)">编辑</button>
                <button v-if="canManage" class="btn-ghost btn-sm danger" @click="delTpl = t">删除</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <TablePager :total="tplTotal" :page="tplPage" :size="tplSize" :page-count="tplPageCount"
        @update:page="gotoTplPage" @update:size="changeTplSize" />
    </div>
    <EmptyState v-else title="暂无策略模板"
      hint="把一套 WAF + 访问控制设成模板，便于批量套用到多个站点">
      <template v-if="canManage" #cta>
        <button class="btn-primary" @click="openCreateTpl"><Icon name="plus" :size="14" /> 新建模板</button>
      </template>
    </EmptyState>
      </div><!-- /策略模板签 -->

      <div class="tab-pane" v-show="tab === 'events'">
    <!-- 威胁日志 / 拦截事件（027）：后台每分钟采集开日志站点的 403/405/429 -->
    <div class="card flush toolbar-card list-card">
      <div class="card-toolbar">
        <Icon name="shield" :size="15" class="sec-ico" />
        <span class="sec-title">威胁日志</span>
        <HintTip wide label="威胁日志说明" :text="threatLogTip">
          <p>仅采集<b>开了独立 access log</b>的站点{{ sitesWithoutLog ? `（当前 ${sitesWithoutLog} 个站点未开，不会出现在此）` : '' }}。要开启某站日志，到「网站 → 编辑站点」打开独立日志。</p>
        </HintTip>
        <span class="count">{{ evtSize === PAGE_SIZE_ALL ? `共 ${events.length} 条` : `本页 ${events.length} 条` }}</span>
        <span class="spacer" />
        <RefreshBtn :disabled="evtLoading" sm @click="loadEvents()" />
      </div>
      <div class="evt-filters">
        <select v-model="evtFilters.site" :disabled="evtLoading" aria-label="按站点筛选">
          <option value="">全部站点</option>
          <option v-for="s in sites" :key="s.id" :value="s.name">{{ s.name }}</option>
        </select>
        <select v-model="evtFilters.status" :disabled="evtLoading" aria-label="按状态码筛选">
          <option value="">全部状态</option>
          <option value="403">403 拦截</option>
          <option value="405">405 方法拒绝</option>
          <option value="429">429 限速</option>
        </select>
        <button class="btn-ghost btn-sm" :disabled="evtLoading" @click="loadEvents()">筛选</button>
      </div>
      <p v-if="evtAllTruncated" class="hint-note is-warn" role="status">
        <Icon name="info" :size="14" class="ic" />
        <span>事件较多，「全部」单次最多加载 {{ ALL_PAGES_MAX_ROWS }} 条（当前 {{ events.length }} 条）；可按站点或状态缩小筛选范围。</span>
      </p>
      <p v-if="evtError" class="err-bar" role="alert"><Icon name="alert" :size="15" class="ic" /><span>{{ evtError }}</span></p>
      <div v-if="events.length" class="t-scroll">
        <table class="fixed" aria-label="拦截事件" v-table-nav>
          <colgroup>
            <col class="w-ets" /><col class="w-etsite" /><col class="w-etip" /><col class="w-etm" /><col class="w-eturi" /><col class="w-etst" /><col class="w-etrule" /><col class="w-etua" />
          </colgroup>
          <thead><tr>
            <th scope="col">时间</th><th scope="col">站点</th><th scope="col">来源 IP</th>
            <th scope="col" class="col-opt">方法</th><th scope="col">路径</th><th scope="col">状态</th><th scope="col">命中规则</th><th scope="col" class="col-opt">UA</th>
          </tr></thead>
          <tbody>
            <tr v-for="e in events" :key="e.id">
              <td class="mono dim nowrap">{{ fmtDateTime(e.ts) }}</td>
              <td class="ellipsis" :title="e.site">{{ e.site }}</td>
              <td class="mono">{{ e.remote_addr }}</td>
              <td class="col-opt mono">{{ e.method }}</td>
              <td class="mono ellipsis" :title="e.uri">{{ e.uri }}</td>
              <td><span class="badge" :class="e.status === 429 ? 'badge-info' : 'badge-danger'">{{ e.status }} {{ evtStatusLabel(e.status) }}</span></td>
              <td class="ellipsis" :title="e.rule || '未归因'">{{ evtRuleLabel(e.rule) }}</td>
              <td class="mono dim ellipsis col-opt" :title="e.user_agent">{{ e.user_agent }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <EmptyState v-else-if="!evtLoading && !evtError" title="暂无拦截事件"
        hint="开启站点的独立 access log 后，被拦截的请求（403/405/429）会在这里出现" />
      <div v-if="evtLoading" class="skeleton box" />
      <!-- 事件流无总数：TablePager 走 total=null 分支，只说「第 X 页」；「全部」按 500/批拉取 -->
      <TablePager :total="null" :page="evtPage" :size="evtSize" :has-next="evtHasMore"
        @update:page="gotoEvtPage" @update:size="changeEvtSize" />
    </div>

    <!-- 拦截告警配置（028）：命中达阈值推站内通知 -->
    <div class="card flush toolbar-card">
      <div class="card-toolbar">
        <Icon name="bell" :size="15" class="sec-ico" />
        <span class="sec-title">拦截告警</span>
        <HintTip wide label="拦截告警说明"
          text="近「时间窗」内单站拦截数超过「阈值」即推送一条站内通知（在顶栏铃铛 / 通知中心查看）；同站每窗至多一条，不刷屏。仅采集开了独立 access log 的站点。">
          <p>近「时间窗」内单站拦截数超过「阈值」即推送一条站内通知（在顶栏铃铛 / 通知中心查看）；同站每窗至多一条，不刷屏。仅采集开了独立 access log 的站点。</p>
        </HintTip>
        <span class="spacer" />
        <RefreshBtn :disabled="alertLoading" sm @click="loadAlert" />
      </div>
      <div class="alert-cfg">
        <p v-if="alertError" class="err-bar" role="alert"><Icon name="alert" :size="15" class="ic" /><span>{{ alertError }}</span></p>
        <label class="al-row"><input type="checkbox" v-model="alertCfg.enabled" :disabled="alertSaving" /> <span>启用拦截告警</span></label>
        <div class="al-fields">
          <label class="blk">阈值（近窗内拦截次数）<input v-model.number="alertCfg.threshold" type="number" min="1" max="100000" :disabled="alertSaving || !alertCfg.enabled" /></label>
          <label class="blk">时间窗（分钟）<input v-model.number="alertCfg.window_min" type="number" min="1" max="1440" :disabled="alertSaving || !alertCfg.enabled" /></label>
          <button class="btn-primary" :disabled="alertSaving" @click="saveAlert">{{ alertSaving ? '保存中…' : '保存' }}</button>
        </div>
      </div>
    </div>

      </div><!-- /日志与告警签 -->

    <!-- 完整说明收进帮助抽屉（A6）；「?」在站点列表卡顶栏。浮层放链尾。 -->
    <HelpDrawer :open="helpOpen" title="WAF 说明" @close="helpOpen = false">
      <p>本页集中设置各站点的访问防护和访问控制，改完点「应用」即可生效；也可把常用配置存成<b>策略模板</b>批量套用。</p>
      <h4>防护档位</h4>
      <ul>
        <li><b>基础档</b>：拦截 SQL 注入、XSS、路径穿越、敏感文件探测、恶意 UA。</li>
        <li><b>严格档</b>：在基础档之上拦截空 UA 和非白名单方法，<b>误杀率更高</b>，不建议作为默认。</li>
      </ul>
      <h4>观察模式</h4>
      <p>档位旁的<b>观察</b>标记表示该站处于观察模式：命中 WAF 规则时<b>只记入威胁日志、不拦截</b>（不返回 403 / 405），用于上线新档位前先观察几天、确认不误杀正常访问。观察期间 <b>CC 限速与并发连接上限仍然生效</b>，敏感文件（<code>.env</code> / <code>*.sql</code> / <code>.git</code> 等）也照旧拒绝。开关在「网站 → 编辑站点」的 WAF 段。</p>
      <h4>方法白名单</h4>
      <p>档位格下方的<b>「方法」</b>按钮可限定该站只放行哪些 HTTP 方法（GET / HEAD / POST / PUT / DELETE / PATCH / OPTIONS），其余方法返回 405。<b>基础档也能配置</b>，不必为了收紧方法切到误杀率更高的严格档。全不选表示清空：严格档回到默认的 7 种方法，基础档不限制方法。</p>
      <h4>访问频率限制</h4>
      <p>每秒请求数填 0 表示不限速；只有限速时突发量才有意义。超限请求返回 429。<code>/.well-known</code> 路径始终放行，避免影响证书自动续期。<b>部分站点暂不支持限速</b>，这类站点的限速项会置灰。</p>
      <h4>按路径限速</h4>
      <p>限速格下方的<b>「路径」</b>按钮可为单个 URI 前缀单独设限速（如 <code>/api</code> 放 500/s、<code>/download</code> 压到 10/s），每条规则独立计数、与整站限速互不挤占。前缀匹配（<code>/api</code> 覆盖 <code>/api</code> 及其子路径），同一前缀只能有一条规则。仅 nginx 后端支持；caddy 后端传非空规则会被拒绝。</p>
      <h4>连接数与空闲超时</h4>
      <p>限速与连接数互不依赖：<b>不限速也能限制每 IP 同时存活的连接数</b>。连接数格下方的<b>「超时」</b>按钮可设置空闲连接保留时长（0 = 不覆盖，沿用默认 75 秒；1~300 秒），用于回收响应完成后长期闲置的连接，防止慢速长连接占满处理配额。仅 nginx 后端支持；caddy 后端不支持站点级空闲超时。</p>
      <h4>访问控制（IP 白名单 / 黑名单）</h4>
      <ul>
        <li>填单个 IP 或网段（仅 IPv4），用逗号或空格分隔。</li>
        <li><b>白名单优先</b>：一旦填写白名单，就只放行名单内的地址，黑名单同时失效（界面对二者互斥置灰）。</li>
      </ul>
      <h4>策略模板</h4>
      <p>模板是一套防护与访问控制预设（档位、限速、突发、IP 名单）。「套用」会把所选站点改成模板的值并开启防护。模板可新建、编辑、删除；删除模板不影响已套用的站点。</p>
      <h4>停用站点</h4>
      <p><b>已停用的站点</b>也能在这里调整：改动会保存，但要等站点启用后才会生效。</p>
    </HelpDrawer>

    <!-- ── 以下浮层一律放链尾：不得插在 v-if / v-else 链中间，也不得嵌进别的浮层 v-if 块内 ── -->

    <!-- 模板 新建 / 编辑 -->
    <Teleport to="body">
    <div v-if="tplModalOpen" class="mask" @click.self="closeTpl">
      <div ref="tplBox" class="modal wide" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">{{ editingTplId == null ? '新建策略模板' : `编辑模板 ${tplForm.name}` }}</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeTpl">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <!-- 仅服务端 / 归属不到输入框的错误走整段条；字段校验见名称输入框下方。 -->
        <p v-if="tplError" class="err-bar form-msg" role="alert">
          <Icon name="alert" :size="15" class="ic" /><span>{{ tplError }}</span>
        </p>
        <label class="blk" :class="{ 'has-err': !!tplNameErr }">名称
          <input v-model="tplForm.name" placeholder="如：博客基础防护" :disabled="tplSaving" />
          <span v-if="tplNameErr" class="field-err" role="alert">{{ tplNameErr }}</span>
        </label>
        <label class="blk">防护档位
          <select v-model="tplForm.profile" :disabled="tplSaving">
            <option value="basic">基础（SQLi / XSS / 路径穿越 / 恶意 UA）</option>
            <option value="strict">严格（+ 空 UA、非白名单方法，误杀率更高）</option>
          </select>
        </label>
        <!-- 能并排的字段并成一行：数值三列、IP 名单两列（字段名/输入框排布见 .tpl-row） -->
        <div class="tpl-row r3">
          <label class="blk"><span class="blk-t">CC 限速（次/秒，0 = 不限速）</span>
            <input v-model.number="tplForm.rate" type="number" min="0" max="1000" :disabled="tplSaving" />
          </label>
          <label class="blk"><span class="blk-t">突发桶（0 = 由 rate×2 计算）</span>
            <input v-model.number="tplForm.burst" type="number" min="0" max="10000"
              :disabled="tplSaving || !tplForm.rate" :title="tplForm.rate ? '' : '需先设限速'" />
          </label>
          <label class="blk"><span class="blk-t">并发连接数（0 = 不限）</span>
            <input v-model.number="tplForm.conn" type="number" min="0" max="10000" :disabled="tplSaving"
              title="每 IP 同时存活的连接数上限；与限速正交" />
          </label>
        </div>
        <div class="tpl-row r2">
          <label class="blk"><span class="blk-t">IP 白名单</span>
            <input v-model="tplForm.ipAllow" class="mono" placeholder="192.168.1.10, 10.0.0.0/24" spellcheck="false"
              :disabled="tplSaving || !!tplForm.ipDeny.trim()"
              title="单 IP 或 CIDR（IPv4），逗号/空格分隔。非空即只放行名单内、其余拒绝" />
          </label>
          <label class="blk" :class="{ 'is-dim': !!tplForm.ipAllow.trim() }"><span class="blk-t">IP 黑名单</span>
            <input v-model="tplForm.ipDeny" class="mono" placeholder="1.2.3.4, 5.6.7.0/24" spellcheck="false"
              :disabled="tplSaving || !!tplForm.ipAllow.trim()"
              :title="tplForm.ipAllow.trim() ? '白名单优先：黑名单被忽略' : '单 IP 或 CIDR（IPv4），逗号/空格分隔'" />
          </label>
        </div>
        <p v-if="tplForm.ipAllow.trim()" class="hint-note">
          <Icon name="info" :size="14" class="ic" />
          <span>已设白名单：黑名单将被忽略（只放行名单内，其余拒绝）。</span>
        </p>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" @click="closeTpl" :disabled="tplSaving">取消</button>
            <button class="btn-primary" :disabled="tplSaving || !tplForm.name.trim()" @click="saveTpl">
              {{ tplSaving ? '保存中…' : '保存' }}
            </button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 模板套用到站点 -->
    <Teleport to="body">
    <div v-if="applyTpl" class="mask" @click.self="closeApply">
      <div ref="applyBox" class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">套用模板「{{ applyTpl.name }}」
            <HintTip text="勾选要套用的站点（默认全选）：" label="套用站点说明" />
          </h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeApply">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <p class="modal-lead">
          将把所选站点的 WAF 与访问控制设为该模板的值：档位 <b>{{ wafProfileLabel(applyTpl.waf_profile) }}</b>、
          限速 <b>{{ applyTpl.rate_per_sec || '不限速' }}</b>、IP 白 <b>{{ (applyTpl.ip_allow ?? []).length }}</b> 项 /
          黑 <b>{{ (applyTpl.ip_deny ?? []).length }}</b> 项。
        </p>
        <p v-if="isCaddy && applyTpl.rate_per_sec" class="warn">当前为 caddy 后端，暂不支持限速——该模板的限速设置不会生效。</p>
        <div class="pick-list">
          <label v-for="s in sites" :key="s.id" class="pick">
            <input type="checkbox" :checked="applyPicks.has(s.id)" @change="togglePick(s.id)" :disabled="applyBusy" />
            <span class="ellipsis">{{ s.name }}</span>
            <span v-if="!s.enabled" class="dim tiny" title="改动会保存，启用站点后才下发">（已停用）</span>
          </label>
        </div>
        <p v-if="applyHasDisabled" class="warn">勾选中含已停用站点：配置会保存，启用站点后才下发。</p>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" @click="closeApply" :disabled="applyBusy">取消</button>
            <button class="btn-primary" :disabled="!canApply || applyBusy || !applyPicks.size" @click="doApplyTpl">
              {{ applyBusy ? '套用中…' : `套用到 ${applyPicks.size} 个站点` }}
            </button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 删除模板确认（低危：仅移除预设，不影响已套用站点） -->
    <ConfirmDialog v-if="delTpl" :open="!!delTpl" danger title="删除策略模板"
      :detail="`将删除模板「${delTpl.name}」。已套用该模板的站点不受影响（其 WAF / 访问控制设置保留）。`"
      @confirm="doDelTpl" @cancel="delTpl = null" />

    <!-- 按 URI 路径的细粒度限速（048）：先存草稿，随站点「应用」一起下发 -->
    <Teleport to="body">
    <div v-if="urOpen" class="mask" @click.self="closeUriRules">
      <div class="modal wide" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">按路径限速 · {{ urName }}</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeUriRules">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <p class="modal-lead">
          为单个 URI 前缀单独设每秒请求上限，每条规则独立计数、与整站限速互不挤占。
          前缀匹配（<code>/api</code> 覆盖 <code>/api</code> 及其子路径），同一前缀只能有一条规则。
          此处仅改草稿，点「保存」后还需在站点行点「应用」才会下发。
        </p>
        <p v-if="urError" class="err-bar form-msg" role="alert">{{ urError }}</p>
        <div class="ur-head">
          <span>路径前缀</span><span>限速（次/秒，1~1000）</span><span>突发桶（0~10000）</span><span />
        </div>
        <div v-for="(r, i) in urRows" :key="i" class="ur-row">
          <input v-model="r.prefix" class="mono" placeholder="/api" spellcheck="false"
            :aria-label="`第 ${i + 1} 条路径前缀`" />
          <input v-model.number="r.rate_per_sec" type="number" min="1" max="1000"
            :aria-label="`第 ${i + 1} 条路径限速`" />
          <input v-model.number="r.burst" type="number" min="0" max="10000"
            :aria-label="`第 ${i + 1} 条路径突发桶`" title="0 = 无突发桶" />
          <button class="btn-ghost btn-sm danger" type="button" :aria-label="`删除第 ${i + 1} 条规则`" @click="delUriRow(i)">删</button>
        </div>
        <p v-if="!urRows.length" class="hint-note"><span>暂无路径规则；整站限速在表格的「CC 限速」列设置。</span></p>
        <button class="btn-ghost btn-sm ur-add" type="button" @click="addUriRow">
          <Icon name="plus" :size="14" /> 添加规则
        </button>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" @click="closeUriRules">取消</button>
            <button class="btn-primary" @click="saveUriRules">保存草稿</button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 空闲连接超时（049）：先存草稿，随站点「应用」一起下发 -->
    <Teleport to="body">
    <div v-if="idleOpen" class="mask" @click.self="closeIdle">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">空闲连接超时 · {{ idleName }}</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeIdle">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <p class="modal-lead">
          设置响应完成后空闲连接的保留秒数，回收长期闲置的连接、防止慢速长连接占用处理配额。
          0 表示不覆盖（沿用默认 75 秒），可填 1~300 秒；与限速、并发连接数互不依赖。
          此处仅改草稿，点「保存」后还需在站点行点「应用」才会下发。
        </p>
        <p v-if="idleError" class="err-bar form-msg" role="alert">{{ idleError }}</p>
        <label class="blk"><span class="blk-t">空闲连接超时（秒，0 = 不覆盖）</span>
          <input v-model.number="idleSec" type="number" min="0" max="300"
            class="num" aria-label="空闲连接超时秒数" />
        </label>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" @click="closeIdle">取消</button>
            <button class="btn-primary" @click="saveIdle">保存草稿</button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 方法白名单（050）：先存草稿，随站点「应用」一起下发（弹窗组件自管勾选与 Esc/焦点陷阱） -->
    <WafMethodDialog :open="mOpen" :site-name="mName" :selected="mSelected"
      @close="closeMethods" @save="saveMethods" />
  </div>
</template>

<style scoped>
/* 仅保留布局级宽度；容器 / 按钮 / 文字色 / 区块标题 / 错误条 / 操作列一律复用 main.css 公共类 */
/* 数字输入随列宽伸缩：写死 92px 在收窄后的列（88px 含 26px 内边距）里会溢出被裁，
   而「列多窄框多宽」才是唯一自洽的口径。
   ⚠ 必须同时去掉原生微调箭头：Chromium 的 spinner 约占 17px，62px 的框里只剩
   21px 文本区——实测 1000 被显示成 100（末位静默丢失，看起来像填错了）。键盘 ↑↓ 仍可调。 */
input.num { width: 100%; }
input.num::-webkit-inner-spin-button,
input.num::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
/* 站点表：访问控制列两个 IP 输入并排。列宽在宽屏档会等比放大（见下），故两个输入
   按单元格内容宽对半分，而非写死 84px：宽屏不留一大截空白，中小屏也不会被裁。 */
.ip { width: calc((100% - 6px) / 2); }
.ip-cell { white-space: nowrap; }
.ip-cell > input + input { margin-left: 6px; }
/* 档位格：select + 观察标记并排。**不能用 flex**——td 失去 table-cell 身份后
   行高与弹性列会一起塌（同 main.css 里那条 td 禁 flex 的纪律），用 nowrap + margin。 */
.prof-cell { white-space: nowrap; }
/* 无观察标记时 select 用满整格；有标记才让出 badge 的宽（否则最常见的「无标记」
   形态反被恒定预留 34px 压成只显示一个「基」字）。 */
.prof-cell > select { width: 100%; }
/* 观察徽章实测占 40px（「观察」24 + 左右 padding 10 + margin-left 6）——
   此前按 34 预留，徽章与 select 一起把单元格撑出 8px（td scrollWidth > clientWidth）。 */
.prof-cell.is-observe > select { width: calc(100% - 40px); }
/* 观察标记复用全局 badge-warn 药丸：不另造一套配色，跨页观感才一致。
   字号用 --fs-12（全站最小字号档，没有 --fs-11）。 */
.prof-cell > .badge { margin-left: 6px; vertical-align: middle; font-size: var(--fs-12); padding: 0 5px; }
/* ?site=<name> 定位行：编辑弹窗跳过来时给出落点，避免在一长串站点里找 */
.row-focus > td { background: var(--c-primary-soft); }
.row-focus > td:first-child { box-shadow: inset 3px 0 0 var(--c-primary); }
.ip-cell .ip:disabled { opacity: .55; }
.ip-cell .ip.dim { opacity: .55; }
/* ── 模板弹窗：能并排的字段并成一行（7 行 → 4 行）──
   名称与档位仍各占整行：档位的选项文案长，并排会被 select 截断成「基础（SQLi / XSS / ...」。
   ⚠ `.modal .blk { margin: 12px 0 }` 是**简写**，网格子项必须归零，否则与 gap 叠加成 26px。 */
.tpl-row { display: grid; gap: 12px 14px; margin: 12px 0; }
.tpl-row.r3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.tpl-row.r2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.tpl-row > .blk { margin: 0; display: flex; flex-direction: column; }
/* 同一行三个字段名长短不一（「CC 限速（次/秒，0 = 不限速）」 vs 「并发连接数（0 = 不限）」）：
   统一占两行高，输入框才会横向对齐。窄屏单列时不需要（见下方媒体查询）。 */
.tpl-row .blk-t { display: block; line-height: 20px; min-height: 40px; margin-bottom: 6px; }
/* 文案极端折行时输入框靠 auto 沉到字段块底部，同排仍对齐（auto 吃到的余量不为负）。
   ⚠ 必须压过 `.modal .blk input` 的 margin-top:6px（那条是 (0,2,1)）。 */
.tpl-row > .blk > input { margin-top: auto; }
@media (max-width: 560px) {
  .tpl-row.r3, .tpl-row.r2 { grid-template-columns: minmax(0, 1fr); }
  .tpl-row .blk-t { min-height: 0; }
  .tpl-row > .blk > input { margin-top: 6px; }
}
/* 套用弹窗的站点勾选列表 */
.pick-list { display: flex; flex-direction: column; gap: 6px; max-height: 240px; overflow-y: auto; margin: 4px 0 8px; }
.pick { display: flex; align-items: center; gap: 8px; font-size: var(--fs-13); }
.pick .ellipsis { min-width: 0; }
.is-dim { opacity: .55; }
/* 站点表列宽（中小屏 <1440）：名称为唯一弹性列（吸收剩余）；其余按实测控件宽定宽——
   此前名称/类型用百分比（10%/7%），同 SitesView 注释所述会把弹性列挤成 0，统一改 px。 */
col.w-wfname { width: auto; }
/* 固定列总和按「控件实宽 + 单元格内边距 26px」定，务必留够余量给唯一的
   弹性列（站点名）：此前总和 1044px > 1280 视口容器 1000px，弹性列被压成 0，
   站点名整列不可见。现总和 892px，1280 下站点名可拿 ~108px。
   宽度分配口径（2026-12 调宽）：访问控制列是两个 IP 输入并排，全表唯一「要往里
   打字」的列，故优先给它 226px（每个输入 ~97px，够显示 192.168.100.200/24）；
   域名 / 限速 / 突发 / 连接数相应收窄——它们是只读文本或 1~5 位数字。
   ⚠ 类型列 56px 不能再压：实测 46px 时「反代 / 静态」折成两行，整行行高 41→64。
   ⚠ 再加列/加宽前先按此口径重算：1280 视口容器 1000px 是硬上限。 */
col.w-wfdom { width: 134px; }
col.w-wfkind { width: 52px; }
col.w-wfon { width: 50px; }
col.w-wfprof { width: 120px; }
col.w-wfrate { width: 82px; }
col.w-wfburst { width: 80px; }
col.w-wfconn { width: 70px; }
col.w-wfip { width: 226px; }
col.w-wfacts { width: 84px; }
/* 模板表列宽（中小屏 <1440）：名称为唯一弹性列；IP 列等宽；操作列容 3 个文字按钮。
   宽屏走下方媒体档的 7 条定宽，避免名称列独吞 898px。
   ⚠ 基础档必须排在 @media **之前**：scoped 编译后二者特异性相同、谁在后谁赢，
   基础档若写在媒体档之后会把宽屏定宽整组盖掉（实测 1920 仍退回 898px）。 */
col.w-tname { width: auto; }
col.w-tprof { width: 80px; }
col.w-trate { width: 96px; }
col.w-tburst { width: 90px; }
col.w-tconn { width: 84px; }
col.w-tipa { width: 112px; }
col.w-tipd { width: 112px; }
col.w-tacts { width: 170px; }
/* ── 宽屏列宽（>=1440）：站点表 9 列、模板表 7 列全按「内容 / 控件实宽」给定宽 ──
   table-layout:fixed 下 Chrome 会把容器余量按这些宽度**等比**分给每一列
   （实测 1920 视口表宽 1640：站点表 1640/1092=1.50 倍，站点名 132→198、域名 122→183；
   模板表同理）。不再像旧版那样把余量全塞给唯一的弹性列（站点名 758px、模板名 898px），
   域名反被 160px 截断。
   宽度口径：访问控制占 252px（1920 下放大到 ~378px，两个 IP 输入各 ~173px，长 CIDR
   也能整段读全）；域名 / 限速 / 突发 / 连接数比旧版收窄，把余量让给 IP 输入。
   ⚠ 断点与列宽绑定（同 SitesView 的 1799 例外，不是通用视口档位）：两张表总和
   分别 1092 / 1140px，均 <= 1440 视口下实测容器 1160px，否则这一档就会横向滚动；
   <1440 沿用上面的「唯一弹性列」布局——中小屏余量本就少，硬铺理想宽反而撑出横滚。 */
@media (min-width: 1440px) {
  col.w-wfname { width: 132px; }
  col.w-wfdom { width: 140px; }
  col.w-wfkind { width: 56px; }
  col.w-wfon { width: 52px; }
  col.w-wfprof { width: 138px; }
  col.w-wfrate { width: 82px; }
  col.w-wfburst { width: 82px; }
  col.w-wfconn { width: 74px; }
  col.w-wfip { width: 252px; }
  col.w-wfacts { width: 84px; }

  /* 策略模板表同档 7 列全定宽：与站点表共用同一断点和同一套等比放大逻辑，
     两张表的列宽密度保持一致。 */
  col.w-tname { width: 200px; }
  col.w-tprof { width: 90px; }
  col.w-trate { width: 110px; }
  col.w-tburst { width: 104px; }
  col.w-tconn { width: 94px; }
  col.w-tipa { width: 152px; }
  col.w-tipd { width: 152px; }
  col.w-tacts { width: 170px; }
}
/* 操作列下限（审计 U-窄屏）：已抽到公共 .col-actions（main.css），此处不再私有重抄 */
/* 拦截告警配置卡 */
.alert-cfg { padding: 0 14px 14px; }
.alert-cfg .err { margin: 4px 0 10px; }
.al-row { display: flex; align-items: center; gap: 8px; font-size: var(--fs-13); margin-bottom: 10px; }
.al-fields { display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap; }
.al-fields .blk { margin: 0; }
.al-fields input[type=number] { width: 130px; }
/* 威胁日志：筛选条 + 说明 + 事件表列宽 */
.evt-filters { display: flex; gap: 8px; align-items: center; padding: 0 14px 10px; flex-wrap: wrap; }
/* 全局 input/select{width:100%} 会让两个下拉各撑满一整行、筛选按钮掉到第三行；
   按控件实宽给 flex-basis，让「两个下拉 + 筛选」同排（窄屏仍可收缩换行）。 */
.evt-filters select { flex: 0 1 180px; width: auto; }
col.w-ets { width: 150px; }
col.w-etsite { width: 90px; }
col.w-etip { width: 120px; }
col.w-etm { width: 60px; }
col.w-eturi { width: auto; }
col.w-etst { width: 116px; }
col.w-etrule { width: 104px; }
col.w-etua { width: 150px; }
/* 批量预演：只读影响面，放在工具条与表格之间；每行压缩成一条，不把表格推太远。 */
.waf-preview { margin: 0 14px 12px; padding: 10px 12px; border-radius: var(--radius-sm);
  border: 1px solid var(--c-border-strong); background: var(--c-surface-2); }
.waf-preview-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px;
  font-size: var(--fs-13); font-weight: 600; }
.waf-preview-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 6px 0; border-top: 1px dashed var(--c-border); font-size: var(--fs-12); }
.waf-preview-row code { overflow-wrap: anywhere; color: var(--c-text-dim); }
/* 按路径限速：限速格下的小入口按钮（不新增列，避免撑破已定宽的 10 列）；
   弹窗内规则行用 4 列网格，末列放删除按钮。 */
.ur-link { display: block; margin-top: 3px; padding: 0; border: 0; background: none;
  color: var(--c-primary); font-size: var(--fs-12); cursor: pointer; white-space: nowrap; }
.ur-link:hover { text-decoration: underline; }
.ur-link:disabled { opacity: .5; cursor: default; text-decoration: none; }
/* 空闲超时按钮挂在更窄的连接数列（70px，内容宽 44px）：真机实测「超时 300」=47px
   会溢出，故限宽并省略，绝不撑破已定宽的表格；单位与完整值在 title / 弹窗里给出。 */
.idle-link { max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.ur-head, .ur-row { display: grid; grid-template-columns: 1.4fr 1fr 1fr 46px; gap: 8px; align-items: center; }
.ur-head { font-size: var(--fs-12); color: var(--c-text-dim); margin: 10px 0 6px; }
.ur-row { margin-bottom: 6px; }
.ur-add { margin-top: 8px; }
.waf-preview-row ul { flex: 1 1 100%; margin: 2px 0 0; padding-left: 18px; color: var(--c-text-dim); }
</style>
