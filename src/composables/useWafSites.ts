/**
 * WAF 页「站点防护」签的全部状态与动作（从 WafView.vue 抽离）。
 *
 * 为什么单独一个 composable：这一签集中了站点加载、逐站草稿、未应用离开守卫、
 * 基线冲突检测、逐站/批量应用与只读预演，以及路径限速 / 空闲超时 / 方法白名单
 * 三个格内弹窗的草稿接线。它们共用同一批 `sites` / `drafts` / `error`，放在 SFC 里
 * 既顶到 `.vue ≤ 1117` 行数上限，也无法脱离 DOM 单测。
 *
 * 视图只负责渲染 `WafSiteTable.vue` 与三个弹窗，模板 CRUD 与威胁日志仍各自的
 * composable 管；`sites` / `canApply` / `error` / `assertFresh` / `load` 由这里
 * 提供给 `useWafTemplates` 与 `useWafEvents`，保持单一事实源。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, errorText, isUnsupported } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { CAP, wafProfileLabel, type Site, type WafTemplate } from '@/api/types'
import { useAsync } from '@/composables/useAsync'
import { toast } from '@/composables/useToast'
import {
  applyBody, draftDirty, hasConflict, toDraft, type Draft,
} from '@/composables/siteWaf'
import { wafSummaryCards } from '@/composables/wafPresentation'
import { useDraftLeaveGuard } from '@/composables/useDraftLeaveGuard'
import { useWafUriRules } from '@/composables/useWafUriRules'
import { useWafIdleTimeout } from '@/composables/useWafIdleTimeout'

/** 批量预演返回结构（只读展示将写哪个文件 / 计划动作，不落盘不写库）。 */
export interface WafDryRun {
  name: string
  target: string
  domains_after: string[]
  actions: { write_conf: boolean; delete_stale: string[]; reload_planned: boolean; backup_manual: boolean; htpasswd_write: boolean }
  warnings: string[]
  validated: boolean
}

export interface WafSitesDeps {
  /** ?site= 深链命中时切回站点签（页签属视图职责，故由 WafView 注入） */
  setTab: (v: string) => void
}

export function useWafSites({ setTab }: WafSitesDeps) {
  const auth = useAuthStore()
  const route = useRoute()

  const sites = ref<Site[]>([])
  // 模板与站点同批加载，供模板页签渲染；CRUD/套用动作见 useWafTemplates。
  const templates = ref<WafTemplate[]>([])
  /** 从 ?site=<name> 定位到的站点行：编辑弹窗跳过来时高亮并滚到视野内 */
  const focusSiteId = ref<number | null>(null)
  const drafts = ref<Record<number, Draft>>({})
  const { error, loading, run } = useAsync()
  const busyId = ref<number | null>(null)

  const canManage = computed(() => auth.can('site.manage'))
  const webSupported = computed(() => auth.supported(CAP.WEBSERVER_MANAGE))
  // 下发 WAF 就是下发 Web 服务器配置 → 与 SitesView 的 canApply 同款门控
  const canApply = computed(() => webSupported.value && canManage.value)
  /** caddy 后端：IP 名单双端都实装，但**限速被有意忽略**（标准 caddy 无 rate_limit） */
  const isCaddy = computed(() => auth.webBackend === 'caddy')

  // ── 离开守卫（P2-4）：实现见 useDraftLeaveGuard（dirtyCount 必须**在 load() 之前**
  // 声明：load 的末行会复位守卫，晚声明会落进 TDZ 抛 ReferenceError）。
  /** 未应用的站点总数（含 IP 访问控制）。 */
  const dirtyCount = computed(() => sites.value.filter((s) => dirty(s)).length)
  const { leaveBlock, reset: resetLeaveBlock } = useDraftLeaveGuard(dirtyCount)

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
      resetLeaveBlock()
    }, undefined, { silent })
  }

  /** 是否有未应用的改动（含 IP 访问控制）。
   *  三条判定语义——IP 比较前先归一、关闭时不比 profile/rate/burst、草稿缺失判不脏——
   *  都在 composables/siteWaf.ts 的 draftDirty 里（那里才有测试盯着）；
   *  本函数只负责**取该站的草稿**（读 reactive 状态属于视图职责）。 */
  function dirty(s: Site): boolean {
    return draftDirty(s, drafts.value[s.id])
  }

  /** ?site=<name>（站点编辑弹窗入口）：load 之后才有站点可匹配，故由 watch(sites) 触发。 */
  async function focusFromQuery() {
    const name = typeof route.query.site === 'string' ? route.query.site.trim() : ''
    const hit = name ? sites.value.find(s => s.name === name) : undefined
    focusSiteId.value = hit?.id ?? null
    // 只有带 ?site= 的深链才切签；无该参数时不得动页签——否则任何一次站点重载
    // （刷新 / 应用后回填）都会把正在看「策略模板」「日志与告警」的用户弹回站点签。
    if (!name) return
    setTab('sites')   // 目标行在站点签，先切签再滚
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

  // ── 按 URI 路径的细粒度限速（第一波④，048）：状态与草稿写回见 useWafUriRules。
  const {
    urRows, urError, urName, urOpen, openUriRules, closeUriRules, addUriRow, delUriRow, saveUriRules,
  } = useWafUriRules(sites, drafts)

  // ── 空闲连接超时（第一波⑤，049）：逐站草稿编辑，与路径规则同款「格下小按钮 + 弹窗」 ──
  const {
    idleSec, idleError, idleName, idleOpen, openIdle, closeIdle, saveIdle,
  } = useWafIdleTimeout(sites, drafts)

  // ── 方法白名单（第一波⑦，050）：逐站草稿编辑 ──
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

  return {
    sites, templates, drafts, error, loading, busyId, focusSiteId,
    canManage, webSupported, canApply, isCaddy,
    dirtyCount, leaveBlock, getDirtyCount: () => dirtyCount.value, isLeaveBlock: () => leaveBlock.value,
    load, dirty, focusFromQuery, assertFresh, summaryCards,
    applyWaf, pending, stoppedPending, batchBusy,
    batchPreview, batchPreviewErr, batchPreviewBusy, previewAll, applyAll,
    urRows, urError, urName, urOpen, openUriRules, closeUriRules, addUriRow, delUriRow, saveUriRules,
    idleSec, idleError, idleName, idleOpen, openIdle, closeIdle, saveIdle,
    mSiteId, mName, mSelected, mOpen, openMethods, closeMethods, saveMethods,
  }
}
