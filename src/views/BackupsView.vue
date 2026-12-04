<script setup lang="ts">
/**
 * 备份（本地 + 可选远端副本）。
 *
 * 能力边界：备份计划（panel = 面板自身数据；site = 站点文件）+ 可选远端副本
 * （WebDAV / S3 兼容）+ 立即执行 + 产物列表 + 从产物恢复（高危，需手输确认词）。
 *
 * 远端相关的两条前端纪律：
 * 1. **凭据永不回显**（后端只回 `remote_has_secret`），所以凭据框永远为空，
 *    空值语义 = "不改动"——与后端的三态约定严格对齐。想清空凭据请改为匿名访问
 *    （清空用户名），而不是把密码框留空（留空不会清掉任何东西）。
 * 2. 前端的必填校验只为**少跑一趟 400**。真正的注入 / SSRF / 配对校验在后端。
 *
 * 状态语义：`last_result` 的 `partial` 表示**本地成功、远端上传失败**——
 * 本地那份是真的，所以不判为失败；但异地副本没成，必须让人一眼看见。
 */
import { ref, onMounted, computed, watch } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAsync } from '@/composables/useAsync'
import { useAuthStore } from '@/stores/auth'
import { CAP, backupKindLabel, backupResultLabel, emptyRemote, fmtDateTime, fmtSize, remoteKindLabel, type RemoteConfig, type SystemBackup, type SystemBackupsResp } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import RiskBanner from '@/components/RiskBanner.vue'
import HelpDrawer from '@/components/HelpDrawer.vue'
import RemoteTargetForm from '@/components/RemoteTargetForm.vue'
import BackupScheduleInput from '@/components/BackupScheduleInput.vue'
import { scheduleDescription } from '@/composables/backupSchedule'
import Icon from '@/components/Icon.vue'
import HelpBtn from '@/components/HelpBtn.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import {
  DR_STEPS, stepCopyText, restoreKeyHint, loadDrExpanded, saveDrExpanded,
} from '@/composables/disasterReadiness'
import SortTh from '@/components/SortTh.vue'
import TablePager from '@/components/TablePager.vue'
import TabBar from '@/components/TabBar.vue'
import HintTip from '@/components/HintTip.vue'
import { useTableControls, type SortColumn } from '@/composables/useTableControls'
import { toast } from '@/composables/useToast'

interface Plan {
  id: number; kind: string; target: string; cron_expr: string | null
  keep_count: number; dest_dir: string; enabled: boolean
  last_run_at: number | null; last_result: string | null
  /** 产物是否静态加密（AES-256-GCM；主密钥不落库，丢了就解不开） */
  encrypt: boolean
  /** 远端副本类型；null = 仅本地 */
  remote_kind: string | null
  remote_url: string | null
  remote_bucket: string | null
  remote_prefix: string | null
  remote_region: string | null
  remote_user: string | null
  /** 是否已存凭据。**只有这个布尔**——凭据值永远不会下发 */
  remote_has_secret: boolean
}
interface Artifact { name: string; size: number; mtime: number }

const auth = useAuthStore()
const plans = ref<Plan[]>([])
// ── 计划表：分页 + 排序（全站表格约定）──
// 文本按字段原文比较；保留份数是数值设置项、加密是布尔；上次执行按时间倒序最有用。
const planSortCols: SortColumn<Plan>[] = [
  { key: 'id', dir: 'asc', compare: (a, b) => a.id - b.id },
  { key: 'kind', dir: 'asc', compare: (a, b) => (a.kind ?? '').localeCompare(b.kind ?? '') },
  { key: 'target', dir: 'asc', compare: (a, b) => (a.target ?? '').localeCompare(b.target ?? '') },
  { key: 'dest_dir', dir: 'asc', compare: (a, b) => (a.dest_dir ?? '').localeCompare(b.dest_dir ?? '') },
  { key: 'keep_count', dir: 'desc', compare: (a, b) => (a.keep_count ?? 0) - (b.keep_count ?? 0) },
  { key: 'encrypt', dir: 'asc', compare: (a, b) => Number(a.encrypt) - Number(b.encrypt) },
  { key: 'remote_kind', dir: 'asc', compare: (a, b) => (a.remote_kind ?? '').localeCompare(b.remote_kind ?? '') },
  { key: 'last_run_at', dir: 'desc', compare: (a, b) => (a.last_run_at ?? 0) - (b.last_run_at ?? 0) },
]
// 默认按 #（id）升序：计划数量少且以 # 定位，按创建顺序稳定展示，刷新/轮询不会来回跳序。
const {
  size: planSize, page: planPage, pageCount: planPageCount, pageRows: planRows,
  total: planTotal, sortDir: planSortDir, toggleSort: planToggleSort,
  changeSize: planChangeSize, gotoPage: planGotoPage, isSorted: planIsSorted,
} = useTableControls<Plan>({
  rows: plans, defaultSize: 100, defaultSort: { key: 'id', dir: 'asc' }, columns: planSortCols,
  persistKey: 'backups.plans',
})
/** 数据库连接（`kind=db` 的目标下拉）。无 DB 权限/不支持时保持空数组，UI 给提示。 */
const dbConns = ref<{ id: number; name: string; engine: string }[]>([])
async function loadDbConns() {
  try {
    dbConns.value = await api.get<{ id: number; name: string; engine: string }[]>(API.db.connections())
  } catch {
    // 备份权限与数据库权限是两件事：这里失败不该影响备份页其余功能
    dbConns.value = []
  }
}

// ── 系统自动备份（面板库每日快照，`panel-<unix>.db`）──
//
// 这块此前在页面上**完全不存在**：产物接口只认 `plan<id>-` 前缀，于是面板每天
// 03:30 在写备份、用户一条都看不到，也不知道它们正在堆积。只读列表，不轮询。
const sysItems = ref<SystemBackup[]>([])
// ── 系统自动备份表：分页 + 排序（文件名含时间戳，时间倒序即最新快照在前）──
const sysSortCols: SortColumn<SystemBackup>[] = [
  { key: 'name', dir: 'asc', compare: (a, b) => (a.name ?? '').localeCompare(b.name ?? '') },
  { key: 'size', dir: 'desc', compare: (a, b) => (a.size ?? 0) - (b.size ?? 0) },
  { key: 'mtime', dir: 'desc', compare: (a, b) => (a.mtime ?? 0) - (b.mtime ?? 0) },
]
const {
  size: sysSize, page: sysPage, pageCount: sysPageCount, pageRows: sysRows,
  total: sysTotal, sortDir: sysSortDir, toggleSort: sysToggleSort,
  changeSize: sysChangeSize, gotoPage: sysGotoPage, isSorted: sysIsSorted,
} = useTableControls<SystemBackup>({
  rows: sysItems, defaultSize: 100, defaultSort: { key: 'mtime', dir: 'desc' }, columns: sysSortCols,
  persistKey: 'backups.sys',
})
const sysError = ref('')
const sysLoading = ref(false)
/** 实际保留份数（后端下发的生效值；页面不得写死 7——改过 backup_keep 的机器会说谎） */
const sysKeep = ref(0)
/** 每日备份是否启用：用于区分「关了」与「还没到 03:30」，两者处置完全不同 */
const sysDailyOn = ref(true)
async function loadSystem() {
  sysLoading.value = true
  try {
    const r = await api.get<SystemBackupsResp>(API.backups.system())
    sysItems.value = r.items ?? []
    sysKeep.value = r.keep ?? 0
    sysDailyOn.value = r.daily_backup !== false
    sysError.value = ''
  } catch (e) {
    // 失败必须说出来：这一卡的全部价值就是"让你知道面板在备份"，静默空白等于骗人
    sysError.value = errorText(e)
  } finally {
    sysLoading.value = false
  }
}
/** 下载走同源导航（cookie 自动带上），不需要额外拼 Authorization。 */
function systemDownloadUrl(name: string) { return API.backups.systemDownload(name) }
function artifactDownloadUrl(planId: number, name: string) { return API.backups.artifactDownload(planId, name) }
const { error, loading, run } = useAsync()
const busy = ref(false)

// 页签：计划管理（新建/列表/产物/编辑）是日常操作，放默认签；系统自动备份是只读巡检，
// 独立成签后不再夹在列表与产物之间。v-show 保状态，切回时表单/分页/选中产物不丢。
type BackupTab = 'plans' | 'system'
const tab = ref<BackupTab>('plans')
const BACKUP_TABS: { value: BackupTab; label: string; icon: string }[] = [
  { value: 'plans', label: '备份计划', icon: 'disk' },
  { value: 'system', label: '系统备份', icon: 'shield' },
]
function setTab(v: string) { tab.value = v as BackupTab }

/** 帮助抽屉（A6）：「新建备份计划」卡头的「?」打开，承载完整的备份约束说明 */
const helpOpen = ref(false)

/**
 * 灾备卡可折叠，但**默认展开**：这是"重装后能不能救回来"的安全提示，
 * 首次进页面必须看见；只有用户主动收起才写入 localStorage，刷新后保持。
 * 收起时卡片头仍保留红色底 + 「重装前必做」徽章 + 摘要，不会整块消失。
 */
const drExpanded = ref(loadDrExpanded())
function toggleDr() {
  drExpanded.value = !drExpanded.value
  saveDrExpanded(drExpanded.value)
}

/** 灾备清单里的命令块默认收起：三步合计 213px，全展开时灾备卡占掉 72% 视口，
 *  把「新建备份计划」挤出首屏。要点（标题 + 一句后果）始终可见，命令按需展开，
 *  「复制命令」不受折叠影响——要执行的人一步复制，不执行的人不必滚过两屏命令。 */
const cmdOpen = ref<Record<string, boolean>>({})
function toggleCmds(id: string) {
  cmdOpen.value = { ...cmdOpen.value, [id]: !cmdOpen.value[id] }
}

/**
 * 灾备清单：只复制命令文本，面板不下发密钥本体。
 * 复制失败必须说出来——静默失败会让人以为密钥副本已经存好了。
 */
async function copyStep(stepId: string) {
  const step = DR_STEPS.find((s) => s.id === stepId)
  if (!step) return
  const text = stepCopyText(step)
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    toast('命令已复制，请在服务器上粘贴执行')
  } catch {
    toast('浏览器不允许自动复制，请手动选中命令复制', 'warn')
  }
}

const form = ref({
  kind: 'panel', target: 'panel', dest_dir: 'plans',
  // 默认开启（G12）：产物一旦离机（U 盘 / 对象存储 / 换机器），未加密等于交出
  // 整站配置与审计明细。代价是「主密钥丢失 = 备份全废」，由风险横幅 + 文档 §4.1
  // 的异地离线副本兜住。真要明文必须自己取消勾选。
  cron_expr: '', keep_count: 7, encrypt: true,
  remote: emptyRemote(),
})

/** 切换类型时重置目标：否则从"站点"切到"数据库"会带着旧站点名，
 *  下拉框显示为空、提交时却把站点名当连接名发出去。 */
watch(() => form.value.kind, (k) => {
  form.value.target = k === 'panel' ? 'panel' : ''
})

// ── 计划编辑（审计 F15）：cron/保留份数/加密/启停 + 远端副本一次改完。
// 后端 PatchReq 本来就同时收这两组字段；拆成两个入口要来回切卡片，且
// 「先取消加密、再开远端」在旧的两步流程里用旧 encrypt 校验，提示对不上。
const editPlan = ref<{
  plan: Plan; cron: string; keep: number; encrypt: boolean; enabled: boolean; dest: string;
  remote: RemoteConfig
} | null>(null)

/** 表单下方的白话摘要：让「每天 03:00」可见，不必读懂表达式。 */
const createScheduleText = computed(() => scheduleDescription(form.value.cron_expr))
const editScheduleText = computed(() => editPlan.value ? scheduleDescription(editPlan.value.cron) : '')
/**
 * 新建 / 编辑两个宽气泡的纯文本版：与气泡 slot 里的文案逐字一致。
 * 宽气泡同时给 text：HintTip 的渲染门控目前只看 text prop，只传 slot 气泡不会渲染。
 */
const createScheduleTip = computed(() => `${createScheduleText.value}。产物保存在面板备份目录下；开启远端副本时必须同时开启静态加密，否则后端会拒绝。`)
const editScheduleTip = computed(() => `${editScheduleText.value}。改执行时间 / 启用立即生效，历史产物关联不变；远端副本与计划字段一次保存。`)

function openEditPlan(p: Plan) {
  error.value = ''
  const k = p.remote_kind === 'webdav' || p.remote_kind === 's3' ? p.remote_kind : ''
  editPlan.value = {
    plan: p,
    cron: p.cron_expr ?? '', keep: p.keep_count,
    encrypt: p.encrypt, enabled: p.enabled, dest: p.dest_dir,
    remote: {
      kind: k,
      url: p.remote_url ?? '',
      bucket: p.remote_bucket ?? '',
      prefix: p.remote_prefix ?? '',
      region: p.remote_region ?? '',
      user: p.remote_user ?? '',
      secret: '', // 永不回显；留空 = 沿用已存凭据
    },
  }
}

async function saveEditPlan() {
  const e = editPlan.value; if (!e) return
  // P2：保留份数 JS 校验
  const kc = Number(e.keep)
  if (!Number.isInteger(kc) || kc < 1 || kc > 365) {
    error.value = '保留份数需为 1-365 之间的整数'
    return
  }
  // 与创建同一条纪律：远端副本必须加密。后端也用**本次提交的 encrypt**校验
  // （require_encryption_for_remote），所以这里拦下的提示与后端 400 语义一致。
  if (e.remote.kind && !e.encrypt) {
    error.value = '开启远端副本时必须勾选「静态加密」：明文备份会落到第三方存储（S3 / WebDAV）'
    return
  }
  busy.value = true; error.value = ''
  try {
    await api.patch(API.backups.patch(e.plan.id), {
      // cron：Some("") = 清空（仅手动执行）；表单已回填现值，只改想要的字段即可
      cron_expr: e.cron.trim(),
      keep_count: kc,
      encrypt: e.encrypt,
      enabled: e.enabled,
      dest_dir: e.dest.trim() || undefined, // 留空 = 不改目标目录
      // 计划字段与远端副本一次提交：后端 PatchReq 原生支持，且用本次的 encrypt
      // 校验远端加密要求（旧的两步流程会用改前的 encrypt，提示对不上）。
      remote: remotePayload(e.remote),
    })
    toast(`已更新计划 #${e.plan.id}（含远端配置）`)
    editPlan.value = null
    await load()
  } catch (err) { error.value = errorText(err) }
  finally { busy.value = false }
}

/**
 * 表单 → 请求体。
 *
 * 凭据为空时**整个字段省略**，与后端"缺省/空串 = 保留已存凭据"的三态语义对齐；
 * 不能发空串去表达"清空"，那会让用户每次改 URL 都顺手把凭据抹掉。
 * s3 → webdav 切换时显式把 bucket/prefix/region 置空，避免残留上一套配置。
 */
function remotePayload(c: RemoteConfig): Record<string, string> {
  if (!c.kind) return { remote_kind: 'none' }
  const p: Record<string, string> = {
    remote_kind: c.kind,
    remote_url: c.url.trim(),
    remote_user: c.user.trim(),
    remote_bucket: c.kind === 's3' ? c.bucket.trim() : '',
    remote_prefix: c.kind === 's3' ? c.prefix.trim() : '',
    remote_region: c.kind === 's3' ? c.region.trim() : '',
  }
  if (c.secret) p.remote_secret = c.secret
  return p
}

/** last_result → 徽章文案已统一到 types.ts 的 backupResultLabel
 *  （此前此处对 'ok' 故意返回英文 "ok"，与全站中文口径不一致）。 */
function resultClass(r: string | null) {
  if (r === 'ok') return 'badge-ok'
  return r === 'partial' ? 'badge-warn' : 'badge-danger'
}

const curArtifacts = ref<{ plan: Plan; items: Artifact[] } | null>(null)
// ── 产物明细表（弹窗内）：分页 + 排序 ──
// 弹窗可能为空（items=[]），组合式要的是全量数组 ref，故先归一再切片。
const artifactRows = computed(() => curArtifacts.value?.items ?? [])
// 恢复/下载通常针对最新一份：时间倒序把最新产物置顶（与 selName 默认取最新一致）。
const artSortCols: SortColumn<Artifact>[] = [
  { key: 'name', dir: 'asc', compare: (a, b) => (a.name ?? '').localeCompare(b.name ?? '') },
  { key: 'size', dir: 'desc', compare: (a, b) => (a.size ?? 0) - (b.size ?? 0) },
  { key: 'mtime', dir: 'desc', compare: (a, b) => (a.mtime ?? 0) - (b.mtime ?? 0) },
]
const {
  size: artSize, page: artPage, pageCount: artPageCount, pageRows: artRows,
  total: artTotal, sortDir: artSortDir, toggleSort: artToggleSort,
  changeSize: artChangeSize, gotoPage: artGotoPage, isSorted: artIsSorted,
} = useTableControls<Artifact>({
  rows: artifactRows, defaultSize: 100, defaultSort: { key: 'mtime', dir: 'desc' }, columns: artSortCols,
  persistKey: 'backups.cur',
})

const canManage = computed(() => auth.enabled(CAP.BACKUP_MANAGE, 'backup.manage'))

async function load() {
  await run(
    async () => { plans.value = await api.get<Plan[]>(API.backups.list()) },
    (e) => { plans.value = []; error.value = errorText(e) },
  )
}
onMounted(() => { load(); loadSystem(); loadDbConns() })

async function create() {
  busy.value = true; error.value = ''
  // P2：保留份数 JS 校验（HTML min/max 可被绕过）
  const kc = Number(form.value.keep_count)
  if (!Number.isInteger(kc) || kc < 1 || kc > 365) {
    error.value = '保留份数需为 1-365 之间的整数'
    busy.value = false
    return
  }
  // 远端副本必须加密。后端同样会拒（400），这里提前拦只是为了给出可操作的提示，
  // 而不是让用户提交后看到一句错误码文案。
  if (form.value.remote.kind && !form.value.encrypt) {
    error.value = '开启远端副本时必须勾选「静态加密」：明文备份会落到第三方存储（S3 / WebDAV），bucket 误公开即整库外泄'
    busy.value = false
    return
  }
  try {
    await api.post(API.backups.create(), {
      kind: form.value.kind,
      target: form.value.kind === 'panel' ? 'panel' : form.value.target.trim(),
      dest_dir: form.value.dest_dir.trim() || 'plans',
      cron_expr: form.value.cron_expr.trim() || undefined,
      keep_count: kc,
      encrypt: form.value.encrypt,
      remote: remotePayload(form.value.remote),
    })
    form.value = {
      kind: 'panel', target: 'panel', dest_dir: 'plans',
      cron_expr: '', keep_count: 7, encrypt: true, remote: emptyRemote(),
    }
    await load()
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}

/**
 * 连接自检（编辑面板内）。测的正是**当前编辑态**的远端配置：后端优先用本次
 * 传入的 remote_secret，没重输则回退到该计划已存凭据（plan_id），因此
 * "改了 URL 没重输密码"也能直接测。后端真的 PUT 探针对象再删掉。
 */
async function testRemote() {
  const e = editPlan.value; if (!e) return
  busy.value = true; error.value = ''
  try {
    const r = await api.post<{ ok: boolean; probe_url: string }>(API.backups.testRemote(), {
      plan_id: e.plan.id,
      remote: remotePayload(e.remote),
    })
    toast(`远端可用：探针对象 ${r.probe_url} 已上传并删除`)
  } catch (err) {
    error.value = `远端连接失败：${errorText(err)}`
  } finally { busy.value = false }
}

async function runPlan(p: Plan) {
  busy.value = true; error.value = ''
  try {
    const r = await api.post<{ task_id: number }>(API.backups.run(p.id), {})
    toast(`已提交备份任务 #${r.task_id}（在任务中心可见）；稍后点「产物」查看`)
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = false; await load() }
}

/** 待删除计划（审计 U5：window.confirm → ConfirmDialog） */
const delPlan = ref<Plan | null>(null)
// 删除确认框自己的错误位：写页面级 error 会被遮罩挡在后面，弹窗看着像没反应
const delErr = ref('')
async function del(p: Plan) {
  busy.value = true; error.value = ''; delErr.value = ''
  try { await api.del(API.backups.remove(p.id)); delPlan.value = null; await load() }
  catch (e) { delErr.value = errorText(e) }
  finally { busy.value = false }
}

/** 远端副本清单（null = 未展开；[] = 已展开但远端为空） */
const remoteItems = ref<string[] | null>(null)
// ── 远端文件表（弹窗内）：纯字符串数组，Row 就是 string ──
const remoteList = computed(() => remoteItems.value ?? [])
const remoteSortCols: SortColumn<string>[] = [
  { key: 'name', dir: 'asc', compare: (a, b) => a.localeCompare(b) },
]
const {
  size: remoteSize, page: remotePage, pageCount: remotePageCount, pageRows: remoteRows,
  total: remoteTotal, sortDir: remoteSortDir, toggleSort: remoteToggleSort,
  changeSize: remoteChangeSize, gotoPage: remoteGotoPage, isSorted: remoteIsSorted,
} = useTableControls<string>({
  rows: remoteList, defaultSize: 100, defaultSort: { key: 'name', dir: 'asc' }, columns: remoteSortCols,
  persistKey: 'backups.remote',
})
const remoteError = ref('')
const remoteLoading = ref(false)
// 切换计划 / 关闭产物卡片后，在途的远端清单响应必须失效，否则 A 的清单会写进 B
let remoteSeq = 0
function invalidateRemote() { ++remoteSeq; remoteLoading.value = false }
async function loadRemote(plan: Plan) {
  const seq = ++remoteSeq
  remoteLoading.value = true
  remoteError.value = ''
  try {
    const r = await api.get<{ items: string[] }>(API.backups.remoteArtifacts(plan.id))
    if (seq !== remoteSeq) return
    remoteItems.value = r.items ?? []
  } catch (e) {
    if (seq !== remoteSeq) return
    // 远端不可达要如实说：此时"看不到清单"不等于"远端没有备份"
    remoteError.value = errorText(e)
    remoteItems.value = []
  } finally {
    if (seq === remoteSeq) remoteLoading.value = false
  }
}

/** 待确认恢复的产物（审计 U5：window.prompt → ConfirmDialog 确认词模式） */
const restoreConfirm = ref<{ plan: Plan; name: string; fromRemote: boolean } | null>(null)
/** 恢复前把「密钥对不对」讲清楚：只认产物后缀，不认计划配置（改过配置后老产物形态可能不同） */
const restoreKeyWarn = computed(() =>
  restoreConfirm.value
    ? restoreKeyHint(restoreConfirm.value.name, restoreConfirm.value.plan.kind)
    : null
)
/**
 * 面板库恢复的离线指引（`kind=panel` 不支持在线恢复，后端诚实 501）。
 *
 * 用常驻弹窗而非 toast：这里面有三条**顺序不能错**的命令和一条"别做什么"的红线，
 * toast 几秒就消失，用户抄到一半没了——而抄错顺序（比如先建了密钥）会让现场
 * 看起来像"产物损坏"，把排查引到完全错误的方向。
 */
const panelRestoreHint = ref<{ name: string } | null>(null)
const PANEL_RESTORE_CMDS = [
  'sudo systemctl stop panel',
  'sudo panel key check /mnt/usb/forkpanel-master.key',
  'sudo panel restore-db <产物路径>',
]
function askRestore(plan: Plan, name: string, fromRemote = false) {
  error.value = ''
  // panel 库是面板自身运行中的库：在线覆盖会损坏 SQLite WAL —— 诚实拒绝，不给假按钮
  if (plan.kind === 'panel') {
    panelRestoreHint.value = { name }
    return
  }
  restoreConfirm.value = { plan, name, fromRemote }
}
async function copyPanelRestore() {
  try {
    await navigator.clipboard.writeText(PANEL_RESTORE_CMDS.join('\n'))
    toast('命令已复制，请在服务器上按顺序执行')
  } catch {
    toast('浏览器不允许自动复制，请手动选中命令复制', 'warn')
  }
}

async function restoreFrom() {
  const rc = restoreConfirm.value
  if (!rc) return
  const { plan, name } = rc

  busy.value = true
  try {
    const r = await api.post<{ task_id: string }>(API.backups.restore(plan.id), {
      artifact: name,
      confirm_token: '覆盖恢复',
      // 远端恢复：后端会先按名字把对象拉回临时文件，再走同一条恢复流程
      ...(rc.fromRemote ? { from_remote: true } : {}),
    })
    toast(`恢复任务已提交（${r.task_id}）。可在「任务中心」查看进度；如需回滚，任务详情里的 output_path 指向恢复前的快照。`)
    restoreConfirm.value = null
  } catch (e) {
    // 失败也要关框：ConfirmDialog 在 emit 前已清空确认词，若继续开着，错误又被遮罩
    // 挡住，用户只会看到「点了没反应」。改为关框 + 全局 toast。
    restoreConfirm.value = null
    toast(`恢复失败：${errorText(e)}`, 'err')
  } finally {
    busy.value = false
  }
}

let artifactsSeq = 0
async function showArtifacts(p: Plan) {
  error.value = ''
  // 切换计划时必须清空上一次选中的产物名：否则在 A 计划选过产物后打开 B 计划，
  // 恢复目标是 A 的产物（selName 全局复用），会导致误恢复。
  selName.value = ''
  const seq = ++artifactsSeq
  try {
    const items = await api.get<Artifact[]>(API.backups.artifacts(p.id))
    if (seq !== artifactsSeq) return   // 已切到别的计划，丢弃本次产物清单
    curArtifacts.value = { plan: p, items: items ?? [] }
    // 换计划时远端清单必须归零：留着上一份清单会让人以为 B 计划在远端有产物
    invalidateRemote()
    remoteItems.value = null
    remoteError.value = ''
  } catch (e) { if (seq === artifactsSeq) error.value = errorText(e) }
}

/** 选中的产物名（恢复目标）。产物按名称倒序，默认取最新一份。 */
const selName = ref('')

</script>

<template>
  <div>
    <EmptyState v-if="!auth.supported(CAP.BACKUP_MANAGE)"
      title="当前环境不支持备份"
      :reason="auth.capabilities[CAP.BACKUP_MANAGE]?.reason ?? undefined" />

    <template v-else>
      <div class="tabs-row"><TabBar :tabs="BACKUP_TABS" :model-value="tab" @change="setTab" /></div>
      <p v-if="error" class="err" role="alert">{{ error }}<button class="btn-ghost btn-sm err-retry" type="button" @click="load">重试</button></p>

      <div class="tab-pane" v-show="tab === 'plans'">
      <!-- 灾备清单常驻首屏并重点标记：最容易忘的不是"怎么备份"，而是
           "备份了但没存密钥 / 没存异地副本"——那种备份在整机故障后等于没备份。 -->
      <section class="card dr-card" aria-label="灾备就绪清单">
        <div class="dr-head">
          <Icon name="alert-circle" :size="17" />
          <b>先做这三件事，否则备份救不了你</b>
          <span class="badge badge-danger">重装前必做</span>
          <!-- 折叠按钮：箭头方向 + aria-expanded 双通道，读屏与视觉一致。
               ⚠ 用 button 包 Icon，不能只给 Icon 挂 click（图标是 svg，点击热区不可靠）。 -->
          <button class="dr-toggle" type="button" :aria-expanded="drExpanded"
            :title="drExpanded ? '收起灾备清单' : '展开灾备清单（3 项必做）'"
            @click="toggleDr">
            <Icon name="chevron" :size="14" class="dr-caret" :class="{ rot: drExpanded }" />
            <span>{{ drExpanded ? '收起' : '展开' }}</span>
          </button>
        </div>
        <!-- 收起时仍留一行摘要：让"有 3 件必做事"继续可见，而不是整块提示消失 -->
        <p v-if="!drExpanded" class="dr-folded">
          已收起。重装前需备好<b>产物异地副本 + 主密钥离线副本</b>（用自签证书还要存 CA 私钥）。
        </p>
        <template v-if="drExpanded">
          <p class="dr-lead">
            备份成功 <b>≠</b> 能恢复。真正决定重装后能不能救回来的，是「备份产物 + 主密钥」两样都还在。
            只做了本地备份、或密钥丢了，整机故障后都等于没有备份。
          </p>
          <ol class="dr-list">
            <li v-for="s in DR_STEPS" :key="s.id" class="dr-step">
              <div class="dr-text">
                <b>{{ s.title }}<span v-if="s.conditional" class="dr-cond">（条件项）</span></b>
                <span>{{ s.desc }}</span>
                <div v-if="s.commands.length" class="dr-cmds">
                  <div class="dr-cmds-bar">
                    <button class="dr-cmds-toggle" type="button" :aria-expanded="!!cmdOpen[s.id]"
                      :title="cmdOpen[s.id] ? '收起命令' : `展开 ${s.commands.length} 条命令`"
                      @click="toggleCmds(s.id)">
                      <Icon name="chevron" :size="12" class="dr-caret" :class="{ rot: cmdOpen[s.id] }" />
                      {{ cmdOpen[s.id] ? '收起命令' : `命令（${s.commands.length}）` }}
                    </button>
                    <button class="btn-ghost btn-sm" type="button" title="复制本步全部命令" @click="copyStep(s.id)">复制命令</button>
                  </div>
                  <template v-if="cmdOpen[s.id]">
                    <code v-for="c in s.commands" :key="c">{{ c }}</code>
                  </template>
                </div>
              </div>
            </li>
          </ol>
        </template>
      </section>

      <section class="card">
        <!-- 说明按钮挂在这里而非列表卡顶栏：它讲的是"备份"这项能力，而新建卡常驻，
             列表卡在零计划时不渲染——挂到列表上会随空列表一起消失。 -->
        <div class="sec-head">
          <Icon name="disk" :size="16" /> 新建备份计划
          <HintTip wide label="新建备份计划说明" :text="createScheduleTip">
            <p><b>{{ createScheduleText }}</b>。产物保存在面板备份目录下；<b>开启远端副本时必须同时开启静态加密</b>，否则后端会拒绝。</p>
          </HintTip>
          <span class="spacer" />
          <HelpBtn title="备份说明" aria-label="备份说明" :expanded="helpOpen" @click="helpOpen = true" />
        </div>
        <div class="row create-row">
          <label>类型
            <select v-model="form.kind">
              <option value="panel">面板数据（SQLite 在线备份）</option>
              <option value="site">站点文件（tar.gz）</option>
              <option value="db">数据库连接（按引擎导出）</option>
            </select>
          </label>
          <label>目标
            <select v-if="form.kind === 'db'" v-model="form.target">
              <option value="" disabled>{{ dbConns.length ? '选择数据库连接…' : '暂无连接（先去「数据库」添加）' }}</option>
              <option v-for="c in dbConns" :key="c.id" :value="c.name">{{ c.name }}（{{ c.engine }}）</option>
            </select>
            <input v-else v-model="form.target" :disabled="form.kind === 'panel'"
              :placeholder="form.kind === 'panel' ? 'panel' : '站点名（如 my-site）'" />
          </label>
          <label>产物子目录
            <input v-model="form.dest_dir" placeholder="plans（相对面板备份根）" />
          </label>
          <label>保留份数<input v-model.number="form.keep_count" type="number" min="1" max="365" /></label>
          <BackupScheduleInput v-model="form.cron_expr" inline />
          <RemoteTargetForm v-model="form.remote" :disabled="!canManage" inline />
          <label class="chk-field" title="加密备份产物，防止文件被拷走后泄露内容。主密钥不入库，请单独备份，丢失后备份将无法解密。开启远端副本时此项必填">静态加密
            <span class="chk-ctl"><input v-model="form.encrypt" type="checkbox" /></span>
          </label>
          <button class="btn-primary" :disabled="!canManage || busy || (form.kind !== 'panel' && !form.target.trim()) || !(Number(form.keep_count) >= 1 && Number.isInteger(Number(form.keep_count)))" @click="create">添加</button>
        </div>

        <!-- 只在真的勾了加密时才提示：常驻红条与页首灾备卡第②步讲的是同一件事，
             读两遍反而都记不住；而没开加密的机器看到"主密钥丢了解不开"只会困惑。 -->
        <RiskBanner v-if="form.encrypt" level="danger" title="这个计划会加密产物，主密钥必须单独存"
          text="主密钥不存入数据库。丢失后，本计划的备份将永远无法解密——请按页首第 ② 步导出并验证异地副本。" />
        <!-- 新建卡只留「会导致提交被拒」的硬约束。远端凭据与「部分成功」的语义、
             数据库按引擎导出的差异都在「备份说明」抽屉里（同一句不在两处说）。
             说明段落已收进上方区块标题旁的气泡（悬停展开），此处不再常驻占版面。 -->
      </section>

    <!-- 首屏必须先给骨架：此前本页 `useAsync()` 只解构了 `{ error, run }`，
         请求还在飞就渲染了「暂无…」空态（带 CTA），数据到达后整块跳变；
         且加载失败时列表区与空列表长得一样，用户分不清是"没有"还是"没加载出来"。 -->
      <div v-if="loading && !plans.length" class="skeleton box" />
      <div v-else-if="planTotal" class="card flush toolbar-card">
        <div class="card-toolbar">
          <span class="count">共 {{ plans.length }} 个计划</span>
          <span class="spacer" />
          <RefreshBtn :disabled="busy" sm @click="load" />
        </div>
        <!-- 横滚只发生在表格上：卡片已改 overflow:hidden，否则窄屏横滚会把工具条一起带走 -->
        <div class="t-scroll">
        <table class="fixed" v-table-nav>
          <colgroup>
            <col class="w-bid" /><col class="w-bkind" /><col class="w-btarget" /><col class="w-bdest" /><col class="w-bkeep" /><col class="w-benc" /><col class="w-bremote" /><col class="w-brun" /><col class="w-bacts" />
          </colgroup>
          <thead><tr>
            <SortTh class="num" label="#" :active="planIsSorted('id')" :dir="planSortDir" @sort="planToggleSort('id')" />
            <SortTh label="类型" :active="planIsSorted('kind')" :dir="planSortDir" @sort="planToggleSort('kind')" />
            <SortTh label="目标" :active="planIsSorted('target')" :dir="planSortDir" @sort="planToggleSort('target')" />
            <SortTh label="产物目录" :active="planIsSorted('dest_dir')" :dir="planSortDir" @sort="planToggleSort('dest_dir')" />
            <SortTh class="col-opt num" label="保留" :active="planIsSorted('keep_count')" :dir="planSortDir" @sort="planToggleSort('keep_count')" />
            <SortTh class="col-opt" label="加密" :active="planIsSorted('encrypt')" :dir="planSortDir" @sort="planToggleSort('encrypt')" />
            <SortTh label="远端" :active="planIsSorted('remote_kind')" :dir="planSortDir" @sort="planToggleSort('remote_kind')" />
            <SortTh label="上次执行" :active="planIsSorted('last_run_at')" :dir="planSortDir" @sort="planToggleSort('last_run_at')" />
            <th />
          </tr></thead>
          <tbody>
            <tr v-for="p in planRows" :key="p.id">
              <td class="num">{{ p.id }}</td>
              <td>{{ backupKindLabel(p.kind) }}</td>
              <td class="mono ellipsis" :title="p.target">{{ p.target }}</td>
              <td class="dim mono ellipsis" :title="p.dest_dir">{{ p.dest_dir }}</td>
              <td class="col-opt num">{{ p.keep_count }}</td>
              <td :class="p.encrypt ? 'col-opt' : 'dim col-opt'">{{ p.encrypt ? '已加密' : '未加密' }}</td>
              <td class="dim">
                <template v-if="p.remote_kind">
                  {{ remoteKindLabel(p.remote_kind) }}
                  <span v-if="p.remote_has_secret" class="badge badge-ok" title="凭据已加密存储，永不回显">凭据</span>
                </template>
                <template v-else>—</template>
                <div v-if="p.remote_url" class="tiny mono">{{ p.remote_url }}</div>
              </td>
              <td class="dim">
                {{ fmtDateTime(p.last_run_at) }}
                <span class="badge" :class="resultClass(p.last_result)" v-if="p.last_result">
                  {{ backupResultLabel(p.last_result) }}
                </span>
              </td>
              <td class="nowrap">
                <button class="btn-ghost btn-sm" :disabled="!canManage || busy"
            :title="canManage ? '' : '无 backup.manage 权限'" @click="runPlan(p)"><Icon name="play" :size="13" /> 执行</button>
                <button class="btn-ghost btn-sm" @click="showArtifacts(p)"><Icon name="list" :size="13" /> 产物</button>
                <button class="btn-ghost btn-sm" :disabled="!canManage"
            :title="canManage ? '' : '无 backup.manage 权限'" @click="openEditPlan(p)"><Icon name="edit" :size="13" /> 编辑</button>
                <button class="btn-ghost btn-sm danger" :disabled="!canManage"
            :title="canManage ? '' : '无 backup.manage 权限'" @click="delErr = ''; delPlan = p"><Icon name="trash" :size="13" /> 删除</button>
              </td>
            </tr>
          </tbody>
        </table>
        </div>
        <TablePager :total="planTotal" :page="planPage" :size="planSize" :page-count="planPageCount"
          @update:page="planGotoPage" @update:size="planChangeSize" />
      </div>
      <EmptyState v-else title="暂无备份计划" />

      <section class="card" v-if="editPlan">
        <div class="sec-head">
          <Icon name="edit" :size="16" />
          编辑计划 #{{ editPlan.plan.id }}（{{ editPlan.plan.kind }}/{{ editPlan.plan.target }}）
          <HintTip wide label="编辑计划说明" :text="editScheduleTip">
            <p><b>{{ editScheduleText }}</b>。改执行时间 / 启用立即生效，历史产物关联不变；远端副本与计划字段一次保存。</p>
          </HintTip>
          <span class="spacer" />
          <button class="btn-ghost btn-sm" :disabled="busy || !editPlan.remote.kind" @click="testRemote"
            title="用当前编辑的远端配置上传一个探针对象再删除，验证目标与凭据是否可用">
            <Icon name="bolt" :size="13" /> 测试连接
          </button>
          <button class="btn-primary" :disabled="!canManage || busy" @click="saveEditPlan">保存</button>
          <button class="btn-ghost btn-sm" @click="editPlan = null">关闭</button>
        </div>

        <div class="row">
          <BackupScheduleInput v-model="editPlan.cron" inline />
          <label>保留份数（1-365）
            <input v-model.number="editPlan.keep" type="number" min="1" max="365" />
          </label>
          <label class="chk-field" title="加密备份产物。主密钥请单独备份，丢失后备份将无法解密。开启远端副本时此项必填">静态加密
            <span class="chk-ctl"><input v-model="editPlan.encrypt" type="checkbox" /></span>
          </label>
          <label class="chk-field">启用
            <span class="chk-ctl"><input v-model="editPlan.enabled" type="checkbox" /></span>
          </label>
          <label>输出目录（留空 = 不改）
            <input v-model="editPlan.dest" placeholder="plans" />
          </label>
          <RemoteTargetForm v-model="editPlan.remote" :disabled="!canManage"
            :has-secret="editPlan.plan.remote_has_secret" inline />
        </div>
      </section>

      <section class="card" v-if="curArtifacts">
        <div class="sec-head">
          <Icon name="disk" :size="16" /> 产物：{{ curArtifacts.plan.kind }}/{{ curArtifacts.plan.target }}
          <span class="spacer" />
          <select v-if="curArtifacts.items.length" v-model="selName" class="sel">
            <option value="" disabled>选择产物…</option>
            <option v-for="a in curArtifacts.items" :key="a.name" :value="a.name">{{ a.name }}</option>
          </select>
          <button
            class="btn-ghost btn-sm danger"
            :disabled="!canManage || busy || !curArtifacts.items.length"
            title="覆盖当前数据：任务内会先自动备份当前态，需手输确认词"
            @click="askRestore(curArtifacts.plan, selName || curArtifacts.items[0]?.name || '')"
          >
            <Icon name="restart" :size="13" /> 从此产物恢复（高危）
          </button>
          <button class="btn-ghost btn-sm"
            :disabled="!curArtifacts.plan.remote_kind || remoteLoading"
            :title="curArtifacts.plan.remote_kind
              ? '列出远端副本——本地盘出事后，只有它能告诉你异地还存着哪几份'
              : '该计划未配置远端副本'"
            @click="loadRemote(curArtifacts.plan)">
            <Icon name="globe" :size="13" /> {{ remoteLoading ? '读取中…' : '远端副本' }}
          </button>
          <button class="btn-ghost btn-sm" @click="invalidateRemote(); curArtifacts = null">关闭</button>
        </div>
        <table v-if="curArtifacts.items.length" class="fixed" v-table-nav>
          <colgroup>
            <col class="w-afile" /><col class="w-asize" /><col class="w-atime" /><col class="w-aact" />
          </colgroup>
          <thead><tr>
            <SortTh label="文件" :active="artIsSorted('name')" :dir="artSortDir" @sort="artToggleSort('name')" />
            <SortTh label="大小" :active="artIsSorted('size')" :dir="artSortDir" @sort="artToggleSort('size')" />
            <SortTh label="时间" :active="artIsSorted('mtime')" :dir="artSortDir" @sort="artToggleSort('mtime')" />
            <th>操作</th>
          </tr></thead>
          <tbody>
            <tr v-for="a in artRows" :key="a.name">
              <td class="mono ellipsis" :title="a.name">{{ a.name }}</td>
              <td>{{ fmtSize(a.size) }}</td>
              <td class="dim">{{ fmtDateTime(a.mtime) }}</td>
              <td><a class="btn-ghost btn-sm" :href="artifactDownloadUrl(curArtifacts.plan.id, a.name)" download>下载</a></td>
            </tr>
          </tbody>
        </table>
        <EmptyState v-else title="暂无产物" hint="点「执行」生成第一份备份产物。" />
        <!-- 分页脚放弹窗（卡片）内表格下方；可见性由 TablePager 自判，不写 v-if -->
        <TablePager :total="artTotal" :page="artPage" :size="artSize" :page-count="artPageCount"
          @update:page="artGotoPage" @update:size="artChangeSize" />

        <!-- 远端副本：与本地列表并列，互不替代。本地那份没了，这里仍在。 -->
        <div v-if="remoteItems" class="remote-block">
          <div class="remote-head">
            <Icon name="globe" :size="14" /> 远端副本
            <span class="dim">（{{ remoteItems.length }}）</span>
            <span class="spacer" />
            <button class="btn-ghost btn-sm" @click="invalidateRemote(); remoteItems = null">收起</button>
          </div>
          <p v-if="remoteError" class="err" role="alert">{{ remoteError }}</p>
          <EmptyState v-else-if="!remoteTotal" title="远端暂无产物" hint="本地与远端各自独立；远端为空不影响本地副本。" />
          <table v-else class="fixed">
            <colgroup><col class="w-afile" /><col class="w-aact" /></colgroup>
            <thead><tr>
              <SortTh label="文件" :active="remoteIsSorted('name')" :dir="remoteSortDir" @sort="remoteToggleSort('name')" />
              <th>操作</th>
            </tr></thead>
            <tbody>
              <tr v-for="n in remoteRows" :key="n">
                <td class="mono ellipsis" :title="n">{{ n }}</td>
                <td>
                  <button class="btn-ghost btn-sm danger" :disabled="!canManage || busy"
                    title="先从远端下载到临时文件，再走同一条恢复流程（仍会先备份当前态）"
                    @click="askRestore(curArtifacts.plan, n, true)">从远端恢复</button>
                </td>
              </tr>
            </tbody>
          </table>
          <TablePager :total="remoteTotal" :page="remotePage" :size="remoteSize" :page-count="remotePageCount"
            @update:page="remoteGotoPage" @update:size="remoteChangeSize" />
        </div>
      </section>

      <!-- 系统自动备份：面板库的每日快照。放在链外独立区块，零计划时也照常显示
           （否则"面板在悄悄备份"这件事只在有计划时才可见，本末倒置）。 -->
      </div><!-- /备份计划签 -->

      <div class="tab-pane" v-show="tab === 'system'">
      <section class="card">
        <div class="sec-head">
          <Icon name="disk" :size="16" /> 系统自动备份
          <span class="spacer" />
          <span class="dim tiny">面板库每日 03:30 · 实际保留 {{ sysKeep }} 份（config.toml [db] backup_keep）</span>
          <button class="btn-ghost btn-sm" type="button" :disabled="sysLoading" @click="loadSystem">
            <Icon name="refresh" :size="13" /> 刷新
          </button>
        </div>
        <p v-if="sysError" class="err" role="alert">{{ sysError }}</p>
        <p v-else-if="sysLoading && !sysItems.length" class="dim">正在读取…</p>
        <p v-else-if="!sysTotal" class="dim">
          {{ sysDailyOn
            ? '暂无系统自动备份（每日 03:30 生成；Nano 档位不做）'
            : '每日自动备份已关闭（config.toml [db] daily_backup = false）——不会自动产生快照，恢复面板库只能靠计划产物' }}
        </p>
        <table v-else class="fixed">
          <colgroup>
            <col class="w-afile" /><col class="w-asize" /><col class="w-atime" /><col class="w-aact" />
          </colgroup>
          <thead><tr>
            <SortTh label="文件" :active="sysIsSorted('name')" :dir="sysSortDir" @sort="sysToggleSort('name')" />
            <SortTh label="大小" :active="sysIsSorted('size')" :dir="sysSortDir" @sort="sysToggleSort('size')" />
            <SortTh label="时间" :active="sysIsSorted('mtime')" :dir="sysSortDir" @sort="sysToggleSort('mtime')" />
            <th>操作</th>
          </tr></thead>
          <tbody>
            <tr v-for="b in sysRows" :key="b.name">
              <td class="mono ellipsis" :title="b.name">{{ b.name }}</td>
              <td>{{ fmtSize(b.size) }}</td>
              <td class="dim">{{ fmtDateTime(b.mtime) }}</td>
              <td><a class="btn-ghost btn-sm" :href="systemDownloadUrl(b.name)" download>下载</a></td>
            </tr>
          </tbody>
        </table>
        <TablePager :total="sysTotal" :page="sysPage" :size="sysSize" :page-count="sysPageCount"
          @update:page="sysGotoPage" @update:size="sysChangeSize" />
      </section>
      </div><!-- /系统备份签 -->
    </template>

    <!-- 删除计划（审计 U5：window.confirm → ConfirmDialog） -->
    <ConfirmDialog
      :open="!!delPlan" danger title="删除备份计划"
      :detail="delPlan ? `确认删除备份计划 #${delPlan.id}（${delPlan.kind}/${delPlan.target}）？注意：不会删除已生成的产物文件。` : ''"
      @confirm="delPlan && del(delPlan)" @cancel="delErr = ''; delPlan = null"
    >
      <p v-if="delErr" class="err-bar form-msg" role="alert">{{ delErr }}</p>
    </ConfirmDialog>

    <!-- 从产物恢复（审计 U5：window.prompt → ConfirmDialog 确认词模式） -->
    <ConfirmDialog
      :open="!!restoreConfirm" danger title="从产物恢复（高危）"
      :detail="restoreConfirm ? `即将用${restoreConfirm.fromRemote ? '【远端副本】' : '【本地产物】'}「${restoreConfirm.name}」覆盖 ${restoreConfirm.plan.target} 的当前数据。任务内会自动先备份当前态（safety 快照，可从任务详情取回），但此操作仍不可逆。` : ''"
      confirm-word="覆盖恢复" @confirm="restoreFrom" @cancel="restoreConfirm = null"
    >
      <!-- 密钥后果与确认词同屏：只在输词那一刻讲清楚，才拦得住"先点了再说" -->
      <div v-if="restoreKeyWarn" class="key-warn" :class="`is-${restoreKeyWarn.level}`" role="note">
        <Icon name="alert-circle" :size="16" />
        <div>
          <b>{{ restoreKeyWarn.title }}</b>
          <p>{{ restoreKeyWarn.text }}</p>
        </div>
      </div>
    </ConfirmDialog>

    <!-- 面板库不能在线恢复：给出停服后的完整离线步骤（顺序不能错） -->
    <ConfirmDialog
      :open="!!panelRestoreHint" title="面板库需要停服后离线恢复"
      :detail="panelRestoreHint ? `产物：${panelRestoreHint.name}。面板自身的库正在被使用，在线覆盖会损坏它，因此这里不提供在线恢复按钮。请登服务器，按下面三步的顺序执行。` : ''"
      confirm-word="我已知晓" @confirm="panelRestoreHint = null" @cancel="panelRestoreHint = null"
    >
      <div class="pr-wrap">
        <div class="key-warn" role="note">
          <Icon name="alert-circle" :size="16" />
          <div>
            <b>顺序不能错：先确认密钥，再恢复</b>
            <p>第 2 步必须成功。若提示「主密钥解不开它」，说明当前密钥不是加密它那一代——此时<b>不要</b>新建一把密钥顶替，那会让现场看起来像「产物损坏」。请先找回异地副本或旧代 <code>master.key.bak-*</code>。</p>
          </div>
        </div>
        <ol class="pr-steps">
          <li>停掉服务，避免覆盖正在写入的库</li>
          <li>用密钥副本验证：能解开库里的密文才算对</li>
          <li>离线恢复：会先校验产物、给当前库留快照、原子替换</li>
        </ol>
        <div class="dr-cmds pr-cmds">
          <code v-for="c in PANEL_RESTORE_CMDS" :key="c">{{ c }}</code>
          <button class="btn-ghost btn-sm" type="button" @click="copyPanelRestore">复制命令</button>
        </div>
      </div>
    </ConfirmDialog>

    <!-- 完整说明收进帮助抽屉（A6）：不占用页面流，头部「?」随时可查。
         浮层组件放链尾：**不得**插在 v-if / v-else 链中间（会打断相邻性，模板编译直接报错）。 -->
    <HelpDrawer :open="helpOpen" title="备份说明" @close="helpOpen = false">
      <p>备份计划把面板数据或站点文件定期保存到本地，也可另存一份到远端（兼容 WebDAV / S3）做异地容灾。</p>
      <h4>加密与密钥</h4>
      <p>备份<b>默认加密</b>，即使文件被拷走也不会直接泄露内容。<b>主密钥不存入数据库——一旦丢失，备份将永远无法解密</b>，请务必导出并保存到异地（用 <code>panel key export</code> 导出、<code>panel key check</code> 验证）。确实需要明文产物时，在新建计划里取消勾选即可。</p>
      <h4>远端副本</h4>
      <p>凭据加密存储且<b>不再显示</b>。远端上传失败<b>不会</b>让本地备份判为失败，但计划会标记「部分成功」并推送通知，方便你及时发现。</p>
      <p><b>必须同时开启静态加密</b>：明文产物不得落到第三方存储，勾了远端却没勾加密，后端会直接拒绝创建。</p>
      <h4>数据库连接</h4>
      <p>按引擎导出：SQLite 复制库文件，MySQL / PostgreSQL 用命令行工具导出为 SQL 文件。恢复前会自动为当前库留一份快照；SQL 文件只校验是否为空，不做内容校验。</p>
      <h4>恢复</h4>
      <p>从备份恢复是<b>高危操作</b>，需手输确认词，确认前请看清将覆盖的目标。</p>
    </HelpDrawer>
  </div>
</template>

<style scoped>
/* 灾备清单：首屏常驻的高危提示。左侧色条 + danger 底色让它不像普通说明段落，
   否则"必做"三个字会被一堆灰色 tip 淹没，小白用户根本不会停下来读。 */
.dr-card { border-left: 3px solid var(--c-danger); background: var(--c-danger-soft); }
.dr-head { display: flex; align-items: center; gap: 8px; font-size: var(--fs-13);
  font-weight: 600; color: var(--c-text); margin-bottom: 12px; }
.dr-head .icon { color: var(--c-danger); flex: none; }
.dr-head .badge { margin-left: auto; }
/* 折叠按钮：箭头默认朝右、展开转 90° 朝下（沿用 AuditView / SitesView 的 chevron 约定）。
   ⚠ `.dr-head .icon` 会把按钮里的箭头也染成红色，这里局部盖回次要文字色。 */
.dr-toggle { display: inline-flex; align-items: center; gap: 3px; flex: none;
  padding: 3px 7px; border: 1px solid var(--c-border); border-radius: var(--radius-sm);
  background: var(--c-glass); color: var(--c-text-dim); font-size: var(--fs-12);
  line-height: 1.2; cursor: pointer; }
.dr-toggle:hover { color: var(--c-text); border-color: var(--c-primary); }
.dr-toggle .icon { color: var(--c-text-dim); flex: none; }
.dr-caret { transition: transform .15s; }
.dr-caret.rot { transform: rotate(90deg); }
/* 收起后的单行摘要：比展开态轻，但仍点出"必做"，不让提示整块消失 */
.dr-folded { margin: 0; font-size: var(--fs-13); line-height: 1.55; color: var(--c-text-dim); }
.dr-folded b { color: var(--c-text); }
.dr-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.dr-step { display: flex; gap: 8px; }
.dr-text { display: flex; flex-direction: column; gap: 4px; min-width: 0;
  font-size: var(--fs-13); line-height: 1.5; color: var(--c-text-dim); }
.dr-text b { color: var(--c-text); }
.dr-cond { font-weight: 400; color: var(--c-warn); }
/* 「备份成功 ≠ 能恢复」这句是全卡的前提：不加粗突出，用户会直接跳到命令区抄命令。 */
.dr-lead { margin: 0 0 12px; font-size: var(--fs-13); line-height: 1.55; color: var(--c-text); }
.dr-lead b { color: var(--c-danger); }
/* 命令**一条一行**：并排换行时后半条常被看漏（尤其 `panel key check <副本>`），
   而那正是"确认副本真能开锁"的关键一步。复制按钮单独占行尾，不参与命令排列。 */
.dr-cmds { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; margin-top: 2px; }
.dr-cmds .btn-ghost { align-self: flex-start; }
/* 命令开关与「复制命令」同一行：复制在折叠态也可用（不需要先展开再复制）。 */
.dr-cmds-bar { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.dr-cmds-toggle {
  display: inline-flex; align-items: center; gap: 4px; height: 30px; padding: 0 8px;
  border: 0; border-radius: var(--radius-xs); background: transparent;
  font-size: var(--fs-12); color: var(--c-text-dim); cursor: pointer;
}
.dr-cmds-toggle:hover { background: var(--c-hover); color: var(--c-text); }
.dr-cmds-toggle .dr-caret { transition: transform .15s ease; }
.dr-cmds-toggle .dr-caret.rot { transform: rotate(90deg); }
.dr-cmds code { display: block; max-width: 100%; font-size: var(--fs-12); padding: 4px 8px;
  border-radius: var(--radius-sm); background: var(--c-surface-2); color: var(--c-text);
  word-break: break-all; }
/* 恢复确认框里的密钥提示。slot 内容由本组件编译，scoped 选择器可命中。 */
.key-warn { display: flex; gap: 8px; align-items: flex-start; padding: 9px 11px;
  border-radius: var(--radius-sm); border: 1px solid var(--c-danger);
  background: var(--c-danger-soft); font-size: var(--fs-13); line-height: 1.5;
  color: var(--c-text); }
.key-warn.is-warn { border-color: color-mix(in srgb, var(--c-warn) 50%, transparent);
  background: var(--c-warn-bg); }
.key-warn .icon { flex: none; margin-top: 1px; color: var(--c-danger); }
.key-warn.is-warn .icon { color: var(--c-warn); }
.key-warn b { display: block; margin-bottom: 2px; }
.key-warn p { margin: 0; color: var(--c-text-dim); }
.key-warn code { font-size: var(--fs-12); }
/* 弹窗的 .modal-extra 默认是横向 flex，块级内容会被挤成并列窄列（命令断成
   `sudo syste / mctl stop`）。这里改为纵向堆叠，并让每块占满整宽。 */
.pr-wrap { display: flex; flex-direction: column; gap: 10px; width: 100%; min-width: 0; }
.pr-wrap .key-warn { padding: 10px 12px; }
.pr-wrap .key-warn > div { min-width: 0; }
/* 面板库离线恢复的三步：序数词本身承载"顺序不能错"。 */
.pr-steps { margin: 0; padding-left: 20px; font-size: var(--fs-13);
  line-height: 1.7; color: var(--c-text-dim); }
.pr-steps li { margin: 0 0 2px; }
.pr-cmds { margin-top: 0; }
/* 远端地址可能很长：允许断行，避免把整张表撑出横向滚动。
   字号走 main.css 公共 .tiny（--fs-12）——这里只补本处额外的两项。 */
.tiny { margin-top: 2px; word-break: break-all; }
/* 勾选项与其它字段统一为两段式：字段名在上、控件在下。控件行 .chk-ctl 与
   输入框同高（38px）且垂直居中放 checkbox——之前把 checkbox+文字塞进单行
   label 的三种对齐（贴底/贴顶/拉伸）都少了上面那行字段名，怎么挪都别扭。 */
.chk-ctl { display: flex; align-items: center; height: 38px; }
.chk-ctl input { width: auto; margin: 0; accent-color: var(--c-primary); }
/* 复选框字段只有「字段名 + 一个小方框」，不需要跟输入/下拉一样宽。
   给固定窄列，把横向空间让给真正需要宽度的字段；
   ⚠ 覆盖全局 .row > label 的 flex:1 / min-width:140px，故 specificity 更高。 */
.row > label.chk-field { flex: 0 0 96px; min-width: 0; }
/* RiskBanner 默认 margin 是「0 0 14px」（上间距交给上游）；这里给新建表单行补同量
   下间距，避免红条紧贴表单、上下节奏断裂。说明段落已收进标题旁的气泡，红条之后
   不再有段落，故红条的下外边距直接充当卡内留白。
   只作用于新建区，编辑弹窗的 .row 后面不是 RiskBanner，不受影响。 */
.create-row { margin-bottom: 14px; }
/* 备份计划表显式列宽（与站点/进程页统一范式：table-layout:fixed + colgroup）。
   操作列 4 个带文字按钮（「远端」已并入「编辑」面板），按「各约 59px + 3×6 间距」
   实测约 254px，取 280 留余量；
   产物目录为唯一弹性列（可能很长），ellipsis 截断、完整值走 title。
   保留/加密在窄屏（<=720px）由 main.css 公共规则隐藏（.col-opt）。 */
.w-bid { width: 4%; }
.w-bkind { width: 8%; }
.w-btarget { width: 12%; }
.w-bdest { width: auto; }     /* 弹性列 */
.w-bkeep { width: 5%; }
.w-benc { width: 8%; }
.w-bremote { width: 9%; }
.w-brun { width: 13%; }
.w-bacts { width: 300px; }    /* 执行 / 产物 / 编辑 / 删除 4 个带文字按钮 */
/* 产物明细表（弹窗内） */
.w-afile { width: auto; }     /* 文件名弹性列 */
.w-asize { width: 90px; }
.w-atime { width: 150px; }
.w-aact  { width: 88px; }
.remote-block { margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--c-border); }
.remote-head { display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: var(--fs-13);
  color: var(--c-text); margin-bottom: 10px; }
.remote-head .icon { color: var(--c-primary); }

/* B9：数字列右对齐（id / 保留份数 / 产物大小）。<col> 的 text-align 级联到该列
   所有 th/td（与 SitesView 的 align:'right' 同一范式）；这些列都是纯数值，
   右对齐后同列数字按个位对齐、便于一眼扫读，与进程表的 PID/CPU/内存一致。 */
/* 数字列右对齐**不写在这里**：<col> 上的 text-align 只是继承值，压不过 main.css 的
   `th,td{text-align:left}`（显式声明优先）——这条规则曾静默失效很久。
   实际由公共 `th.num, td.num{text-align:right}` 承担，单元格上标 .num 即可。 */

</style>
