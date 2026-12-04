<script setup lang="ts">
/**
 * 计划任务（用户 cron，不是面板内部任务）。
 *
 * 表达式是**平台本地语义**：Linux 是 cron 五段。UI 的快捷设置只把常用周期
 * 编成规范字符串，且只识别自己生成的那几种格式；用户手写的复杂表达式
 * 原样保留，不做通用解析。校验仍由后端负责，错误原样展示。
 */
import { ref, onMounted, computed, watch } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAsync } from '@/composables/useAsync'
import { useAuthStore } from '@/stores/auth'
import { CAP, cronKindLabel, cronRunStateBadge, fmtDateTime, timeMode, type CronRun } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import HintTip from '@/components/HintTip.vue'
import Icon from '@/components/Icon.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import CronScheduleBar from '@/components/CronScheduleBar.vue'
import SortTh from '@/components/SortTh.vue'
import TablePager from '@/components/TablePager.vue'
import { useModal } from '@/composables/useModal'
import { toast } from '@/composables/useToast'
import { useTableControls, type SortColumn } from '@/composables/useTableControls'
import { matchFields } from '@/composables/listSearch'

interface Job {
  id: string; name: string; expr: string; kind: string; command: string; user: string
  enabled: boolean; timeout_sec: number
  last_run_at: number | null; last_status: string | null; next: number[]
  /** 并发上限：1=互斥（防重入），0=不限制；后端对 >1 诚实拒绝 */
  max_overlap: number
  /** Webhook 回调：地址与事件子集（start/success/failure） */
  webhook_url: string | null
  webhook_events: string[]
}

const auth = useAuthStore()
const jobs = ref<Job[]>([])

// 全站表格约定：分页 + 排序走 useTableControls，页脚用 <TablePager>。
// 计划任务的「名称」就是任务标识 Job.id（新建时的 name 落库为 id），故按 id 排序；
// 表达式/命令/用户为文本列；上次执行按时间降序（最近跑过的在前），
// 下次预览按最近一次命中升序（无下次命中 = 一年内不触发，排到最后）。
const cronSortCols: SortColumn<Job>[] = [
  { key: 'id', dir: 'asc', compare: (a, b) => (a.id ?? '').localeCompare(b.id ?? '') },
  { key: 'expr', dir: 'asc', compare: (a, b) => (a.expr ?? '').localeCompare(b.expr ?? '') },
  { key: 'command', dir: 'asc', compare: (a, b) => (a.command ?? '').localeCompare(b.command ?? '') },
  { key: 'user', dir: 'asc', compare: (a, b) => (a.user ?? '').localeCompare(b.user ?? '') },
  { key: 'last_run_at', dir: 'desc', compare: (a, b) => (a.last_run_at ?? 0) - (b.last_run_at ?? 0) },
  { key: 'next', dir: 'asc', compare: (a, b) => (a.next?.[0] ?? Number.MAX_SAFE_INTEGER) - (b.next?.[0] ?? Number.MAX_SAFE_INTEGER) },
]
// 任务名（Job.id）/ 表达式 / 命令 / 执行用户都是表里可见的字段：
// 搜「backup」找任务、搜「/opt/」找命令，比逐行扫表达式快得多。
const q = ref('')
const filteredJobs = computed(() => jobs.value.filter(j => matchFields(q.value, [
  j.id, j.expr, j.command, j.user,
])))
const { size, page, pageCount, pageRows, total, sortDir, toggleSort, changeSize, gotoPage, isSorted } =
  useTableControls<Job>({
    rows: filteredJobs, defaultSize: 100, defaultSort: { key: 'id', dir: 'asc' }, columns: cronSortCols,
    persistKey: 'cron.jobs',
  })
/** 改搜索词回第一页 */
watch(q, () => { page.value = 1 })
const { error, loading, run } = useAsync()
const note = ref('')
/**
 * 新建表单。字段集合对齐后端 `CreateReq`（cron.rs:143）与**编辑弹窗**——
 * 此前只有 name/expr/user/command，于是新建出来的任务一律「默认启用、超时 30 分钟、
 * 无 Webhook」，想改只能先建再点编辑；而编辑弹窗里超时/启用/Webhook 都是齐的。
 * 创建态与编辑态的字段不对等，是这条流程最反直觉的地方。
 */
const WEBHOOK_EVENTS = ['start', 'success', 'failure'] as const
type WebhookEvent = typeof WEBHOOK_EVENTS[number]
/** 空串 = 不回调；勾选事件与后端同口径（start/success/failure）。 */
function defaultForm() {
  return {
    name: '',
    expr: '',
    command: '',
    user: 'root',
    timeout_sec: 1800,
    enabled: true,
    max_overlap: 1,
    webhook_url: '',
    webhook_events: ['success', 'failure'] as WebhookEvent[],
  }
}
const form = ref(defaultForm())
const del = ref<Job | null>(null)

/**
 * 名称格式判据——与后端 `panel_core::rules::is_valid_path_segment` 同口径
 * （字母数字、下划线、连字符；会作为 crontab 里的标识）。
 *
 * 前端先拦一遍不是为了「替代后端」，而是因为只靠后端时用户要等一次 400 才知道
 * 规则是什么。按项目约定，新增拒绝类约束必须「后端判定 + 前端提交前拦 + 文案提示」
 * 三处同步，缺一处就会变成「只见 400 不知改哪」。
 */
const NAME_RE = /^[A-Za-z0-9_-]+$/
function nameIssue(name: string): string | null {
  const v = name.trim()
  if (!v) return '请填写名称'
  if (!NAME_RE.test(v)) return '名称只允许字母、数字、下划线与连字符（会作为 crontab 标识）'
  return null
}
/** 表单内联错误：与页面级 error 分开，避免「填错一个字段」被当成整页失败。
    这里只留**归属不到具体输入框**的错误（无权限等）；必填/格式类校验一律走
    下面各字段的 field-* 文案，就近显示在对应输入框下方。 */
const formErr = ref('')
const nameWarn = computed(() => (form.value.name ? nameIssue(form.value.name) : null))

/** 新建任务的字段级校验错误：提交时按字段写入，用户改该字段即清空。 */
const createErrs = ref<Partial<Record<'name' | 'expr' | 'command' | 'timeout', string>>>({})

// 编辑态：PATCH /api/v1/cron/jobs/{id}
const edit = ref<Job | null>(null)
const editForm = ref({
  expr: '', command: '', user: '', enabled: true, timeout_sec: 60,
  max_overlap: 1, webhook_url: '', webhook_events: ['success', 'failure'] as WebhookEvent[],
})
const editBusy = ref(false)
/** 编辑弹窗里归属不到具体输入框的错误（无权限 / 服务端拒绝）。 */
const editError = ref('')
/** 编辑弹窗的字段级校验错误：就近显示在超时输入框下方。 */
const editErrs = ref<Partial<Record<'timeout', string>>>({})

async function load() {
  error.value = ''
  // 请求级门控：系统无 crontab 时 scheduler.manage=no，列表端点返 501
  if (!auth.supported(CAP.SCHEDULER_MANAGE)) return
  await run(
    async () => { jobs.value = await api.get<Job[]>(API.cron.jobs()) },
    (e) => { jobs.value = []; error.value = errorText(e) },
  )
}

// 手动触发一次：后端把它排进任务队列并立刻返回 task_id，
// 不在请求里等脚本跑完（脚本可能跑几分钟，HTTP 请求等不起）。
const runBusy = ref<string | null>(null)
/** 刚提交执行得到的任务 id：提示条里要给它一个**真链接**（连同状态徽标一起显示）。 */
const lastTaskId = ref<number | null>(null)
async function runNow(j: Job) {
  runBusy.value = j.id; error.value = ''; note.value = ''; lastTaskId.value = null
  try {
    const r = await api.post<{ task_id: number; created: boolean }>(API.cron.run(j.id), {})
    // note 只留纯文本部分；跳转链接放模板里（纯文本串里的"任务中心"用户点不了）
    note.value = `已提交执行「${j.id}」（任务 #${r.task_id}）`
    lastTaskId.value = r.task_id
    load()
  } catch (e) { error.value = errorText(e) }
  finally { runBusy.value = null }
}
// ── 执行历史：只列面板手动触发的记录（系统 crontab 自动执行不经过面板）──
const historyJob = ref<Job | null>(null)
const historyRuns = ref<CronRun[]>([])
const historyErr = ref('')
const historyBusy = ref(false)
const historyBox = ref<HTMLElement | null>(null)

async function openHistory(j: Job) {
  historyJob.value = j
  historyRuns.value = []
  historyErr.value = ''
  historyBusy.value = true
  try {
    historyRuns.value = await api.get<CronRun[]>(API.cron.runs(j.id))
  } catch (e) {
    // 弹窗叠在列表上：错误必须落在弹窗内，页面级 error 会被遮罩挡住
    historyErr.value = errorText(e)
  } finally { historyBusy.value = false }
}
function refreshHistory() { if (historyJob.value) void openHistory(historyJob.value) }
function closeHistory() {
  historyJob.value = null
  historyRuns.value = []
  historyErr.value = ''
}
const { close: closeHistoryModal } = useModal(() => !!historyJob.value, historyBox, closeHistory)

/** state 是真相；exit_code 只是补充（被信号杀掉时为 null，不谎报成 0）。 */
function runStateText(r: CronRun): string {
  if (r.state === 'ok') return `成功 · exit ${r.exit_code ?? 0}`
  if (r.state === 'failed') return r.exit_code == null ? '失败 · 无退出码' : `失败 · exit ${r.exit_code}`
  return r.state
}
/** 未结束不伪造耗时。 */
function runDuration(r: CronRun): string {
  if (r.started_at == null || r.finished_at == null) return '—'
  const sec = Math.max(0, r.finished_at - r.started_at)
  if (sec < 60) return `${sec}s`
  return sec % 60 === 0 ? `${Math.floor(sec / 60)}m` : `${Math.floor(sec / 60)}m ${sec % 60}s`
}

onMounted(() => { void load(); void loadTemplates() })

// 预览时刻的限定词必须跟显示时区一致：后端只下发 Unix 秒（cron 表达式本身按
// 服务器时区求值），前端按 timeMode 渲染——写死「本地时间」会在 UTC 模式下自相矛盾。
const tzLabel = computed(() => (timeMode.value === 'utc' ? 'UTC' : '本地时间'))

const canManage = computed(() => auth.enabled(CAP.SCHEDULER_MANAGE, 'cron.manage'))

// 创建按钮加 busy 态（审计 U8）：此前请求期间按钮可重复点击，产生重复任务
const createBusy = ref(false)
async function create() {
  error.value = ''; note.value = ''; formErr.value = ''; createErrs.value = {}
  // 前置校验：名称格式 + 表达式/命令必填 + 超时范围（与编辑弹窗的约束同值，
  // 避免「新建能过、编辑被拒」）。校验规则原样保留，只是把文案挂到对应输入框下方。
  const bad = nameIssue(form.value.name)
  if (bad) { createErrs.value = { name: bad }; return }
  if (!form.value.expr.trim()) { createErrs.value = { expr: '请填写执行频率' }; return }
  if (!form.value.command.trim()) { createErrs.value = { command: '请填写命令' }; return }
  const to = Number(form.value.timeout_sec)
  if (!Number.isFinite(to) || to < 1 || to > 604800) {
    createErrs.value = { timeout: '超时需为 1-604800 之间的整数（秒）' }
    return
  }
  createBusy.value = true
  try {
    await api.post(API.cron.jobs(), {
      name: form.value.name.trim(), expr: form.value.expr,
      command: form.value.command, user: form.value.user,
      timeout_sec: to,
      enabled: form.value.enabled,
      max_overlap: form.value.max_overlap,
      // 空串 = 不设置（后端把空串当「未设置」）；不要传 null，YAML/JSON 语义会变
      webhook_url: form.value.webhook_url.trim(),
      webhook_events: [...form.value.webhook_events],
    })
    // 成功后 toast：同页的「执行」「Webhook 测试」都有反馈，创建这条主操作此前
    // 只静默清空表单，用户无法确认到底成没成（只能靠列表里是否多了一行）。
    toast(`已创建计划任务「${form.value.name.trim()}」`)
    form.value = defaultForm()
    load()
  } catch (e) { formErr.value = errorText(e) }
  finally { createBusy.value = false }
}

async function doDelete() {
  if (!del.value) return
  try { await api.del(API.cron.job(del.value.id)); del.value = null; load() }
  // 失败也关框：否则确认框继续盖着、错误在遮罩后
  catch (e) { del.value = null; toast(`删除任务失败：${errorText(e)}`, 'err') }
}

/**
 * 「上次执行结果」徽标配色。
 *
 * 后端 `run_outcome` 只产出三种形态：`ok` / `exit N` / `killed：…`，只有 `ok` 算成功，
 * 其余（含 exit 0 以外的任何退出码、被信号杀掉）一律红色失败。
 * ⚠ 不能直接借用 `taskStateBadge`：它的入参是 queued/running/… 六态，
 * 传 `exit 1` 会落到默认的 badge-warn（黄色）——失败显示成「警告」，与任务中心的
 * 红色失败徽标不一致。
 */
function lastStatusBadge(s: string): string {
  return s === 'ok' ? 'badge-ok' : 'badge-danger'
}

/** 事件勾选：保证返回的是已知键，且顺序稳定（后端也会 sort/dedup）。 */
function normalizeEvents(events: string[]): WebhookEvent[] {
  return WEBHOOK_EVENTS.filter(e => events.includes(e))
}
function toggleEvent(events: WebhookEvent[], e: WebhookEvent): WebhookEvent[] {
  return normalizeEvents(events.includes(e) ? events.filter(x => x !== e) : [...events, e])
}

function openEdit(j: Job) {
  edit.value = j
  editForm.value = {
    expr: j.expr, command: j.command, user: j.user,
    enabled: j.enabled, timeout_sec: j.timeout_sec || 60,
    max_overlap: j.max_overlap === 0 ? 0 : 1,
    webhook_url: j.webhook_url ?? '',
    // 库里可能没有任何事件（旧任务）→ 按后端默认补齐，不展示成「一个都没勾」。
    webhook_events: j.webhook_events?.length ? [...j.webhook_events] as WebhookEvent[] : ['success', 'failure'],
  }
  editError.value = ''
  editErrs.value = {}
}
function closeEdit() { edit.value = null; editBusy.value = false; editErrs.value = {} }

// Esc 关闭 + Tab 焦点陷阱 + 打开聚焦 + 关闭后焦点返还（此前本弹窗只有点遮罩和 ✕）。
// X / 点遮罩 / 取消按钮统一走 closeEditModal。
const editBox = ref<HTMLElement | null>(null)
const { close: closeEditModal } = useModal(() => !!edit.value, editBox, closeEdit)

// ── 表达式预览：POST /cron/preview（纯计算零副作用，本地时区语义） ──
const previewNext = ref<number[]>([])
const previewExpr = ref('')
const previewBusy = ref(false)

async function doPreview(expr: string) {
  if (!expr) return
  previewBusy.value = true
  try {
    const r = await api.post<{ expr: string; next: number[] }>(API.cron.preview(), { expr })
    previewNext.value = r.next ?? []
    previewExpr.value = r.expr
  } catch (e) {
    previewNext.value = []
    previewExpr.value = ''
    // 预览也可能发生在编辑弹窗内：页面级 error 会被 .mask 挡住，改走全局 toast
    toast(`预览失败：${errorText(e)}`, 'err')
  } finally { previewBusy.value = false }
}

async function saveEdit() {
  if (!edit.value) return
  if (!canManage.value) { editError.value = '无计划任务管理权限'; return }
  // P2：超时清空后 v-model.number 得 '' → Number('')=0，会下发非法超时；显式拦截
  const to = Number(editForm.value.timeout_sec)
  if (!Number.isFinite(to) || to < 1 || to > 604800) {
    editErrs.value = { timeout: '超时需为 1-604800 之间的整数（秒）' }
    return
  }
  editBusy.value = true; editError.value = ''; editErrs.value = {}
  try {
    await api.patch(API.cron.job(edit.value.id), {
      expr: editForm.value.expr,
      command: editForm.value.command,
      user: editForm.value.user,
      enabled: editForm.value.enabled,
      timeout_sec: to,
      max_overlap: editForm.value.max_overlap,
      webhook_url: editForm.value.webhook_url.trim(),
      webhook_events: [...editForm.value.webhook_events],
    })
    closeEdit(); load()
  } catch (e) { editError.value = errorText(e) }
  finally { editBusy.value = false }
}


// ── Webhook 测试 / 触发（cron.webhook/test + cron/jobs/{id}/webhook）──
const webhookBusy = ref(false)
async function testWebhook() {
  const url = form.value.webhook_url.trim()
  if (!url) return
  webhookBusy.value = true; error.value = ''; note.value = ''
  try {
    await api.post(API.cron.webhookTest(), { url })
    note.value = `Webhook「${url}」探测成功`
    toast('Webhook 探测成功')
  } catch (e) { error.value = errorText(e) }
  finally { webhookBusy.value = false }
}

const trigBusy = ref<string | null>(null)
async function triggerWebhook(j: Job) {
  trigBusy.value = j.id; error.value = ''; note.value = ''
  try {
    await api.post(API.cron.webhookTrigger(j.id), {})
    note.value = `已向任务「${j.id}」配置的 Webhook 发送测试事件`
    toast('已触发 Webhook')
  } catch (e) { error.value = errorText(e) }
  finally { trigBusy.value = null }
}

// ───────────────────────── 任务模板 ─────────────────────────
/**
 * 模板 = 「新建任务的预置字段」，不是「任务本体」。
 *
 * 三条设计前提：
 * 1. **只填充、不绑定**：选中模板后字段被灌进 form，之后随便改；模板与建出来的
 *    任务之间没有任何关联，删模板不影响已建任务（后端无外键，见迁移 037）。
 * 2. **不填充名称**：任务名在系统里唯一（落库即 crontab 标识），照模板名字填
 *    第二次就会撞重名。所以命中模板后清空名称并聚焦，由用户给这一次起名。
 * 3. **模板取不到/为空都要能手动建**：`templates` 为空时整条模板栏不渲染，
 *    新建表单与「没有模板功能」时完全一致。
 */
interface Tpl {
  id: number; name: string; description: string
  expr: string; command: string; user: string
  timeout_sec: number; webhook_url: string | null
  created_at: number; updated_at: number
}
const templates = ref<Tpl[]>([])
const tplPick = ref('')
const tplNote = ref('')
const nameInput = ref<HTMLInputElement | null>(null)

async function loadTemplates() {
  // 模板是「锦上添花」：拉取失败不该把整页打成错误态（新建任务本身还能用）。
  // 静默降级为「没有模板」，只在控制台留痕。
  try {
    templates.value = await api.get<Tpl[]>(API.cron.templates())
  } catch (e) {
    templates.value = []
    console.warn('[cron] 任务模板加载失败，已降级为手动创建：', errorText(e))
  }
}

function applyTemplate() {
  const t = templates.value.find(x => String(x.id) === tplPick.value)
  if (!t) { tplNote.value = ''; return }
  form.value = {
    ...defaultForm(),
    // 名称刻意留空：任务名唯一，沿用模板名必然撞重名
    name: '',
    expr: t.expr,
    command: t.command,
    user: t.user || 'root',
    timeout_sec: t.timeout_sec || 1800,
    webhook_url: t.webhook_url ?? '',
  }
  formErr.value = ''
  tplNote.value = `已按「${t.name}」填充${t.description ? `（${t.description}）` : ''}，请填写任务名称`
  // 焦点落到名称框：填充后唯一缺的就是名字
  requestAnimationFrame(() => nameInput.value?.focus())
}

// ── 模板管理弹窗：列出 / 新建 / 编辑 / 删除 ──
const tplOpen = ref(false)
const tplBox = ref<HTMLElement | null>(null)
const tplErr = ref('')
/** 模板表单的字段级校验错误：就近显示在对应输入框下方；tplErr 只留给服务端错误。 */
const tplErrs = ref<Partial<Record<'name' | 'description' | 'expr' | 'command' | 'timeout', string>>>({})
const tplBusy = ref(false)
/** 正在编辑的模板 id；null = 新建态 */
const tplEditing = ref<number | null>(null)
const tplForm = ref({
  name: '', description: '', expr: '', command: '',
  user: 'root', timeout_sec: 1800, webhook_url: '',
})
const tplDel = ref<Tpl | null>(null)

function resetTplForm() {
  tplEditing.value = null
  tplForm.value = {
    name: '', description: '', expr: '', command: '',
    user: 'root', timeout_sec: 1800, webhook_url: '',
  }
  tplErr.value = ''
  tplErrs.value = {}
}

function openTplManager() {
  tplOpen.value = true
  resetTplForm()
  loadTemplates()
}
function closeTplManager() {
  tplOpen.value = false
  tplDel.value = null
  resetTplForm()
}
const { close: closeTplModal } = useModal(() => tplOpen.value, tplBox, closeTplManager)

function editTemplate(t: Tpl) {
  tplEditing.value = t.id
  tplForm.value = {
    name: t.name, description: t.description, expr: t.expr, command: t.command,
    user: t.user, timeout_sec: t.timeout_sec, webhook_url: t.webhook_url ?? '',
  }
  tplErr.value = ''
  tplErrs.value = {}
}

const tplNameIssue = computed(() => {
  const v = tplForm.value.name.trim()
  if (!v) return null
  return v.length > 64 ? '模板名最多 64 个字符' : null
})

async function saveTemplate() {
  tplErr.value = ''; tplErrs.value = {}
  // 前置校验与后端同口径：名称/表达式/命令必填，超时 1~604800
  // 规则原样保留，文案就近挂到各自输入框下方。
  const name = tplForm.value.name.trim()
  if (!name) { tplErrs.value = { name: '请填写模板名' }; return }
  if (name.length > 64) { tplErrs.value = { name: '模板名最多 64 个字符' }; return }
  if (tplForm.value.description.length > 200) {
    tplErrs.value = { description: '说明最多 200 个字符' }; return
  }
  if (!tplForm.value.expr.trim()) { tplErrs.value = { expr: '请填写 cron 表达式' }; return }
  if (!tplForm.value.command.trim()) { tplErrs.value = { command: '请填写命令' }; return }
  const to = Number(tplForm.value.timeout_sec)
  if (!Number.isFinite(to) || to < 1 || to > 604800) {
    tplErrs.value = { timeout: '超时需为 1-604800 之间的整数（秒）' }
    return
  }
  tplBusy.value = true
  const body = {
    name, description: tplForm.value.description.trim(),
    expr: tplForm.value.expr.trim(), command: tplForm.value.command,
    user: tplForm.value.user.trim() || 'root',
    timeout_sec: to,
    webhook_url: tplForm.value.webhook_url.trim(),
  }
  try {
    if (tplEditing.value == null) {
      await api.post(API.cron.templates(), body)
      toast(`已创建模板「${name}」`)
    } else {
      await api.put(API.cron.template(tplEditing.value), body)
      toast(`已保存模板「${name}」`)
    }
    resetTplForm()
    await loadTemplates()
    // 选择框里的旧选项可能已被改名/删除，重置避免指向不存在的 id
    if (tplPick.value && !templates.value.some(t => String(t.id) === tplPick.value)) tplPick.value = ''
  } catch (e) { tplErr.value = errorText(e) }
  finally { tplBusy.value = false }
}

async function deleteTemplate() {
  if (!tplDel.value) return
  const t = tplDel.value
  tplDel.value = null
  tplErr.value = ''
  try {
    await api.del(API.cron.template(t.id))
    toast(`已删除模板「${t.name}」`)
    if (tplEditing.value === t.id) resetTplForm()
    if (tplPick.value === String(t.id)) { tplPick.value = ''; tplNote.value = '' }
    await loadTemplates()
  } catch (e) { tplErr.value = errorText(e) }
}
</script>

<template>
  <div>
    <EmptyState v-if="!auth.supported(CAP.SCHEDULER_MANAGE)"
      title="当前环境不支持计划任务"
      :reason="auth.capabilities[CAP.SCHEDULER_MANAGE]?.reason ?? undefined" />

    <template v-else>
      <p v-if="error" class="err" role="alert">{{ error }}<button class="btn-ghost btn-sm err-retry" type="button" @click="load">重试</button></p>
      <!-- 提示条：提交执行后给的是**可点的**任务中心深链（带 ?task=id 直达那条输出）。
           此前把「去任务中心可看输出」写成纯文本，用户只能自己找入口。 -->
      <p v-if="note" class="note" role="status">
        {{ note }}
        <RouterLink v-if="lastTaskId != null" class="note-link"
          :to="{ path: '/cron/tasks', query: { task: String(lastTaskId) } }">去任务中心查看输出</RouterLink>
      </p>

      <section class="card cron-create" id="cron-create-card">
        <div class="sec-head">
          <Icon name="clock" :size="16" /> 新建任务
          <span class="spacer" />
        </div>
        <!-- 模板入口：只做「填充」，不做「绑定」。选了模板就把字段灌进下面的表单，
             之后怎么改都是这次新建的事，模板本身不受影响。
             没有模板时这一条整体不渲染——手动创建路径完全不受影响。 -->
        <div v-if="templates.length" class="tpl-bar">
          <label class="tpl-pick">
            <span>模板</span>
            <select v-model="tplPick" aria-label="从模板填充新建任务表单" @change="applyTemplate">
              <option value="">不使用模板（手动填写）</option>
              <option v-for="t in templates" :key="t.id" :value="String(t.id)">{{ t.name }}</option>
            </select>
          </label>
          <span v-if="tplNote" class="tpl-note">{{ tplNote }}</span>
          <button v-if="canManage" type="button" class="btn-ghost btn-sm tpl-manage" @click="openTplManager">
            <Icon name="gear" :size="13" /> 管理模板
          </button>
        </div>
        <!-- 一个模板都没有时，仍给管理入口（否则第一次就永远建不了模板） -->
        <p v-else-if="canManage" class="tpl-empty">
          还没有任务模板。<button type="button" class="link-btn" @click="openTplManager">创建一个</button>
          ，之后新建任务可一键填充常用字段。
        </p>

        <div class="cron-fields">
          <!-- 两行：第一行基础信息、第二行回调与频率。九列挤一行的老布局在 1440 档
               总和 1138px > 容器 1114px（页面横向溢出 79px），且 Webhook 事件列只剩
               160px，failure 被挤到第二行。 -->
          <div class="cron-row r1">
            <label :class="{ 'has-err': !!createErrs.name || !!nameWarn }">名称
              <input ref="nameInput" v-model="form.name" placeholder="backup-db"
              :aria-invalid="!!createErrs.name || !!nameWarn" aria-describedby="cron-name-hint"
              @input="delete createErrs.name" />
              <span v-if="nameWarn" id="cron-name-hint" class="field-err">{{ nameWarn }}</span>
              <span v-else-if="createErrs.name" class="field-err" role="alert">{{ createErrs.name }}</span>
            </label>
            <label :class="{ 'has-err': !!createErrs.command }">命令
              <input v-model="form.command" placeholder="/usr/local/bin/backup.sh"
              :aria-invalid="!!createErrs.command" @input="delete createErrs.command" />
              <span v-if="createErrs.command" class="field-err" role="alert">{{ createErrs.command }}</span>
            </label>
            <label>执行用户<input v-model="form.user" placeholder="root" /></label>
            <label :class="{ 'has-err': !!createErrs.timeout }">超时(秒)
              <input v-model.number="form.timeout_sec" type="number" min="1" max="604800"
              :aria-invalid="!!createErrs.timeout" @input="delete createErrs.timeout" />
              <span v-if="createErrs.timeout" class="field-err" role="alert">{{ createErrs.timeout }}</span>
            </label>
            <label>并发上限
              <select v-model.number="form.max_overlap" aria-label="并发上限">
                <option :value="1">1 · 互斥（防重入）</option>
                <option :value="0">0 · 不限制</option>
              </select>
            </label>
          </div>
          <div class="cron-row r2">
            <label>Webhook URL
              <span class="webhook-url-field">
                <input v-model="form.webhook_url" placeholder="留空 = 不回调" :disabled="webhookBusy" />
                <button class="btn-ghost webhook-test-btn" type="button" title="测试连通性"
                  :disabled="!canManage || !form.webhook_url.trim() || webhookBusy"
                  @click.stop="testWebhook">
                  {{ webhookBusy ? '测试中…' : '测试' }}
                </button>
              </span>
            </label>
            <label class="enable-field">
              <span>启用</span>
              <span class="switch-wrap"><span class="switch"><input type="checkbox" v-model="form.enabled" /><i /></span></span>
            </label>
            <fieldset class="webhook-events">
              <legend>Webhook 事件</legend>
              <label v-for="e in WEBHOOK_EVENTS" :key="e">
                <input type="checkbox" :checked="form.webhook_events.includes(e)"
                  :disabled="!form.webhook_url.trim()" @change="form.webhook_events = toggleEvent(form.webhook_events, e)" />
                {{ e }}
              </label>
            </fieldset>
            <CronScheduleBar v-model="form.expr" :disabled="createBusy" />
          </div>
          <!-- 表达式输入由子组件承载，错误挂在它正下方 -->
          <span v-if="createErrs.expr" class="field-err" role="alert" style="margin-top: -6px">{{ createErrs.expr }}</span>
          <div class="cron-actions">
            <!-- 必填项为空不禁用按钮：否则点击走不到 create()，下方各字段的
                 field-err 永远无法出现（校验形同虚设）。必填判定交给 create()。 -->
            <button class="btn-primary" :disabled="!canManage || createBusy" @click="create">
              {{ createBusy ? '创建中…' : '创建' }}</button>
            <button class="btn-ghost" :disabled="!form.expr || previewBusy" @click="doPreview(form.expr)">
              {{ previewBusy ? '计算中…' : '预览执行时刻' }}
            </button>
          </div>
        </div>
        <!-- 名称格式提示已就近挂在名称输入框下方（与上面的 field-err 同处），
             不再在整张表单底部重复一遍。formErr 只留归属不到字段的错误。 -->
        <p v-if="formErr" class="err-bar" role="alert">{{ formErr }}</p>

        <p v-if="previewExpr === form.expr" class="tip preview-tip">
          下次执行（{{ tzLabel }}）：<span class="mono">{{ previewNext.length ? previewNext.map(fmtDateTime).join('　') : '一年内无命中（检查日期字段）' }}</span>
        </p>
      </section>

      <!-- 动作收进卡片顶栏（同 ProcessesView 范式）：去掉只放一个「刷新」的页面级
           page-head 横条；横滚交给内部 .t-scroll。
           ⚠️ 卡片不再用 v-if="jobs.length"——否则空列表时整张卡（含刷新）一起消失，
           刷新按钮就点不到了。空态改为下方独立的 v-if="!jobs.length"。 -->
      <div class="card flush toolbar-card">
        <div class="card-toolbar">
          <Icon name="clock" :size="16" />
          <span class="count">
            <template v-if="q.trim()">找到 {{ filteredJobs.length }} / 共 {{ jobs.length }} 个任务</template>
            <template v-else>共 {{ jobs.length }} 个任务</template>
          </span>
          <span class="spacer" />
          <input v-model="q" class="filter" type="search" autocomplete="off" placeholder="搜索名称 / 命令 / 表达式…"
            aria-label="搜索计划任务" />
          <button v-if="q" class="btn-ghost btn-sm" type="button" title="清空搜索" @click="q = ''">清空</button>
          <RefreshBtn sm @click="load" />
        </div>
        <div class="t-scroll">
        <div v-if="loading && !jobs.length" class="skeleton box" />
        <table v-else-if="jobs.length" class="fixed" v-table-nav>
          <!-- 列宽：命令为唯一弹性列；用户列窄屏隐藏（.col-opt，多为 root/面板用户）。 -->
          <colgroup>
            <col class="w-cjid" /><col class="w-cjexpr" /><col class="w-cjcmd" /><col class="w-cjuser" /><col class="w-cjlast" /><col class="w-cjnext" /><col class="w-cjacts" />
          </colgroup>
          <thead><tr>
            <SortTh label="名称" :active="isSorted('id')" :dir="sortDir" @sort="toggleSort('id')" />
            <SortTh label="表达式" :active="isSorted('expr')" :dir="sortDir" @sort="toggleSort('expr')" />
            <SortTh label="命令" :active="isSorted('command')" :dir="sortDir" @sort="toggleSort('command')" />
            <SortTh class="col-opt" label="用户" :active="isSorted('user')" :dir="sortDir" @sort="toggleSort('user')" />
            <SortTh label="上次执行" :active="isSorted('last_run_at')" :dir="sortDir" @sort="toggleSort('last_run_at')" />
            <SortTh class="col-next" label="下次预览" :active="isSorted('next')" :dir="sortDir" @sort="toggleSort('next')" />
            <th />
          </tr></thead>
          <tbody>
            <tr v-for="j in pageRows" :key="j.id">
              <td class="ellipsis" :title="j.id">
                {{ j.id }}
                <span class="job-meta">
                  <span class="badge" :title="j.max_overlap === 0 ? '并发上限 0：不限制' : '并发上限 1：互斥（防重入）'">{{ j.max_overlap === 0 ? '不限并发' : '互斥' }}</span>
                  <span v-if="j.webhook_url" class="badge" :title="`Webhook：${j.webhook_events.join(', ') || '默认事件'}`">hook</span>
                </span>
              </td>
              <td class="mono">{{ j.expr }}</td>
              <td class="mono dim ellipsis" :title="j.command">{{ j.command }}</td>
              <td class="col-opt">{{ j.user }}</td>
              <!-- 「上次执行」必须带成败：此前只显示时间，用户看到「10-20 03:00」却不知道
                   那次成没成（`last_status` 在后端有回写、前端类型里也声明了，但从没渲染）。
                   取值来自后端 `run_outcome`：ok / exit N / killed：… -->
              <td class="last-cell">
                <span class="last-time">{{ fmtDateTime(j.last_run_at) }}</span>
                <span v-if="j.last_run_at != null && j.last_status" class="badge last-status"
                  :class="lastStatusBadge(j.last_status)" :title="j.last_status">{{ j.last_status }}</span>
              </td>
              <td class="dim col-next">
                <span v-for="(t, i) in j.next.slice(0, 2)" :key="i">{{ fmtDateTime(t) }}<br /></span>
              </td>
              <td class="nowrap">
                <button class="btn-ghost btn-sm" :disabled="!canManage || runBusy === j.id"
                  title="立即执行一次（不等到表达式触发的时刻）" @click="runNow(j)">
                  <Icon name="play" :size="14" /> {{ runBusy === j.id ? '提交中' : '执行' }}
                </button>
                <button class="btn-ghost btn-sm" :disabled="historyBusy"
                  title="查看面板手动触发的执行记录" @click="openHistory(j)">历史</button>
                <button class="btn-ghost btn-sm" :disabled="!canManage"
          :title="canManage ? '' : '无 cron.manage 权限'" @click="openEdit(j)">编辑</button>
                <button class="btn-ghost btn-sm danger" :disabled="!canManage"
          :title="canManage ? '' : '无 cron.manage 权限'" @click="del = j">删除</button>
              </td>
            </tr>
            <tr v-if="!pageRows.length"><td colspan="7">
              <EmptyState :title="`没有匹配「${q.trim()}」的任务`"
                hint="换个关键词，或清空搜索查看全部任务。">
                <template #cta>
                  <button class="btn-ghost" type="button" @click="q = ''">清空搜索</button>
                </template>
              </EmptyState>
            </td></tr>
          </tbody>
        </table>
        </div>
        <!-- 分页脚：放在 .t-scroll 之外、同一张卡片内；可见性由组件自判 -->
        <TablePager :total="total" :page="page" :size="size" :page-count="pageCount"
          @update:page="gotoPage" @update:size="changeSize" />
      </div>
      <EmptyState v-if="!loading && !jobs.length" title="暂无计划任务"
        hint="用上方的「新建任务」卡片添加第一个定时任务，例如每天凌晨备份数据库。" />

      <ConfirmDialog :open="!!del" danger title="删除计划任务"
        :detail="`将删除 ${del?.id}，该任务的后续执行会一并取消。`"
        @confirm="doDelete" @cancel="del = null" />

      <!-- 编辑弹窗：PATCH /cron/jobs/{id}。浮层 Teleport 到 body，避免被祖先裁切 -->
      <Teleport to="body">
      <div v-if="edit" class="mask" @click.self="closeEditModal">
        <div ref="editBox" class="modal wide stack" role="dialog" aria-modal="true">
          <div class="modal-head">
            <div class="modal-title">
              <h3 class="mono">{{ edit.id }}</h3>
            </div>
            <HintTip wide label="编辑任务说明">
              <p>修改将直接写入 crontab 并同步面板元数据</p>
            </HintTip>
            <!-- 统一关闭按钮（此前是文字符号 ✕，字重与基线随字体漂移） -->
            <button class="modal-close" type="button" aria-label="关闭" @click="closeEditModal">
              <Icon name="close" :size="16" />
            </button>
          </div>

          <!-- 仅归属不到输入框的错误走整段条；字段校验见各输入框下方。 -->
          <p v-if="editError" class="err-bar form-msg" role="alert">{{ editError }}</p>

          <CronScheduleBar v-model="editForm.expr" :disabled="editBusy" />

          <div class="row">
            <label>执行用户<input v-model="editForm.user" placeholder="root" :disabled="editBusy" /></label>
            <label :class="{ 'has-err': !!editErrs.timeout }">超时(秒)<input v-model.number="editForm.timeout_sec" type="number" min="1" max="604800" :disabled="editBusy"
              :aria-invalid="!!editErrs.timeout" @input="delete editErrs.timeout" />
              <span v-if="editErrs.timeout" class="field-err" role="alert">{{ editErrs.timeout }}</span>
            </label>
          </div>
          <div class="field"><label>命令</label><input v-model="editForm.command" placeholder="/usr/local/bin/backup.sh" :disabled="editBusy" /></div>
          <label class="switch-row">
            <span>启用</span>
            <span class="switch">
              <input type="checkbox" v-model="editForm.enabled" :disabled="editBusy" /><i />
            </span>
          </label>
          <div class="row">
            <label>并发上限<select v-model.number="editForm.max_overlap" :disabled="editBusy">
              <option :value="1">1 · 互斥（防重入）</option>
              <option :value="0">0 · 不限制</option>
            </select></label>
            <label>Webhook URL<input v-model="editForm.webhook_url" placeholder="留空 = 不回调" :disabled="editBusy" /></label>
          </div>
          <fieldset class="webhook-events edit-events">
            <legend>Webhook 事件</legend>
            <label v-for="e in WEBHOOK_EVENTS" :key="e">
              <input type="checkbox" :checked="editForm.webhook_events.includes(e)" :disabled="editBusy || !editForm.webhook_url.trim()"
                @change="editForm.webhook_events = toggleEvent(editForm.webhook_events, e)" />
              {{ e }}
            </label>
          </fieldset>
          <p v-if="previewExpr === editForm.expr" class="tip">
            下次执行（{{ tzLabel }}）：<span class="mono">{{ previewNext.length ? previewNext.map(fmtDateTime).join('　') : '一年内无命中（检查日期字段）' }}</span>
          </p>

          <div class="modal-foot">
            <div class="modal-actions">
              <button class="btn-ghost" :disabled="editBusy" @click="closeEditModal">取消</button>
            <button class="btn-ghost" :disabled="!editForm.expr || previewBusy" @click="doPreview(editForm.expr)">
              {{ previewBusy ? '计算中…' : '预览执行时刻' }}
            </button>
            <button class="btn-ghost" :disabled="!canManage || trigBusy === edit?.id" @click="triggerWebhook(edit)">
              <Icon name="bell" :size="14" /> {{ trigBusy === edit?.id ? '触发中…' : '触发 Webhook' }}
            </button>
            <span class="spacer" />
            <button class="btn-primary" :disabled="editBusy || !editForm.expr || !editForm.command || !(Number(editForm.timeout_sec) >= 1 && Number.isFinite(Number(editForm.timeout_sec)))"
                    @click="saveEdit">
              {{ editBusy ? '保存中…' : '保存' }}
            </button>
            </div>
          </div>
        </div>
      </div>
      </Teleport>

      <!-- 执行历史弹窗：根层级 + Teleport（浮层塞进条件块内，真机一个 .mask 都不出） -->
      <Teleport to="body">
      <div v-if="historyJob" class="mask" @click.self="closeHistoryModal">
        <div ref="historyBox" class="modal wide stack" role="dialog" aria-modal="true" aria-label="执行历史">
          <div class="modal-head">
            <div class="modal-title">
              <h3 class="mono">执行历史 · {{ historyJob.id }}</h3>
            </div>
            <HintTip wide label="执行历史说明">
              <p>最近 100 条；被日志清理策略删掉的输出会提示文件不存在。</p>
            </HintTip>
            <button class="modal-close" type="button" aria-label="关闭" @click="closeHistoryModal">
              <Icon name="close" :size="16" />
            </button>
          </div>
          <!-- 「系统 crontab 自动执行不经过面板」是解释「为什么这里没有记录」的**唯一**线索，
               空历史时用户正是靠它才知道不是面板坏了 ⇒ 必须常驻可见。 -->
          <p class="modal-lead">仅面板手动触发；系统 crontab 自动执行不经过面板，无法记录</p>
          <p v-if="historyErr" class="err-bar" role="alert">{{ historyErr }}</p>
          <div v-else-if="historyBusy" class="skeleton box" />
          <EmptyState v-else-if="!historyRuns.length" title="暂无执行记录"
            hint="点列表里的「执行」触发一次后，这里会显示时间、结果与输出。" />
          <table v-else class="fixed history-table">
            <colgroup><col class="w-hstart" /><col class="w-hstate" /><col class="w-hdur" /><col class="w-hact" /></colgroup>
            <thead><tr><th>开始时间</th><th>结果</th><th>耗时</th><th>输出</th></tr></thead>
            <tbody>
              <tr v-for="r in historyRuns" :key="r.id">
                <td class="mono">{{ fmtDateTime(r.started_at) }}</td>
                <td><span class="badge" :class="cronRunStateBadge[r.state]">{{ runStateText(r) }}</span></td>
                <td class="mono">{{ runDuration(r) }}</td>
                <td><RouterLink class="note-link" :to="{ path: '/cron/tasks', query: { task: r.id } }">查看输出</RouterLink></td>
              </tr>
            </tbody>
          </table>
          <div class="modal-foot">
            <div class="modal-actions">
              <button class="btn-ghost" @click="closeHistoryModal">关闭</button>
              <button class="btn-ghost" :disabled="historyBusy" @click="refreshHistory">刷新</button>
            </div>
          </div>
        </div>
      </div>
      </Teleport>

      <!-- 确认框叠在模板管理弹窗之上：必须 level2，否则同 z-index 下谁在上碰运气 -->
      <ConfirmDialog :open="!!tplDel" danger level2 title="删除任务模板"
        :detail="`将删除模板「${tplDel?.name}」。已用它创建过的任务不受影响（模板只是新建时的预置字段）。`"
        @confirm="deleteTemplate" @cancel="tplDel = null" />

      <!-- 模板管理弹窗。⚠ 必须留在 v-if="tplOpen" 块之外的**根层级**：
           浮层若被塞进条件块内，编译器与单测都察觉不到，真机一个 .mask 都不出。
           且 Teleport 到 body——祖先有 backdrop-filter 会造 fixed 包含块。 -->
      <Teleport to="body">
      <div v-if="tplOpen" class="mask" @click.self="closeTplModal">
        <div ref="tplBox" class="modal wide stack" role="dialog" aria-modal="true" aria-label="任务模板管理">
          <div class="modal-head">
            <div class="modal-title">
              <h3>任务模板</h3>
            </div>
            <HintTip wide label="任务模板说明">
              <p>模板只是新建任务时的预置字段，改模板不会影响已创建的任务</p>
            </HintTip>
            <button class="modal-close" type="button" aria-label="关闭" @click="closeTplModal">
              <Icon name="close" :size="16" />
            </button>
          </div>

          <!-- 仅归属不到某个输入框的错误（服务端拒绝、网络异常）走整段条；
               字段校验一律就近显示在各自输入框下方。 -->
          <p v-if="tplErr" class="err-bar" role="alert">{{ tplErr }}</p>

          <!-- 已有模板列表 -->
          <div v-if="templates.length" class="tpl-list">
            <div v-for="t in templates" :key="t.id" class="tpl-item" :class="{ 'is-editing': tplEditing === t.id }">
              <div class="tpl-item-main">
                <div class="tpl-item-name">
                  <span class="mono">{{ t.name }}</span>
                  <span v-if="t.description" class="tpl-item-desc">{{ t.description }}</span>
                </div>
                <div class="tpl-item-sub mono">{{ t.expr }} · {{ t.user }} · {{ t.timeout_sec }}s</div>
              </div>
              <button type="button" class="btn-ghost btn-sm" @click="editTemplate(t)">编辑</button>
              <button type="button" class="btn-ghost btn-sm danger-ghost" @click="tplDel = t">删除</button>
            </div>
          </div>
          <p v-else class="empty-inline">还没有模板。填下表建第一个即可。</p>

          <div class="tpl-form">
            <div class="sec-head">{{ tplEditing == null ? '新建模板' : '编辑模板' }}</div>
            <CronScheduleBar v-model="tplForm.expr" :disabled="tplBusy" />
            <!-- 表达式输入由子组件承载，错误挂在它正下方 -->
            <span v-if="tplErrs.expr" class="field-err" role="alert" style="margin-top: -6px">{{ tplErrs.expr }}</span>
            <div class="row">
              <label :class="{ 'has-err': !!tplErrs.name || !!tplNameIssue }">模板名<input v-model="tplForm.name" :disabled="tplBusy" placeholder="每日备份"
                :aria-invalid="!!tplErrs.name || !!tplNameIssue" aria-describedby="tpl-name-hint"
                @input="delete tplErrs.name" />
                <span v-if="tplNameIssue" id="tpl-name-hint" class="field-err">{{ tplNameIssue }}</span>
                <span v-else-if="tplErrs.name" class="field-err" role="alert">{{ tplErrs.name }}</span>
              </label>
              <label>执行用户<input v-model="tplForm.user" :disabled="tplBusy" placeholder="root" /></label>
            </div>
            <div class="field">
              <label :class="{ 'has-err': !!tplErrs.description }">说明<input v-model="tplForm.description" :disabled="tplBusy"
                placeholder="可选，例如：每天凌晨备份数据库" :aria-invalid="!!tplErrs.description"
                @input="delete tplErrs.description" />
                <span v-if="tplErrs.description" class="field-err" role="alert">{{ tplErrs.description }}</span>
              </label>
            </div>
            <div class="field">
              <label :class="{ 'has-err': !!tplErrs.command }">命令<input v-model="tplForm.command" :disabled="tplBusy"
                placeholder="/usr/local/bin/backup.sh" :aria-invalid="!!tplErrs.command"
                @input="delete tplErrs.command" />
                <span v-if="tplErrs.command" class="field-err" role="alert">{{ tplErrs.command }}</span>
              </label>
            </div>
            <div class="row">
              <label :class="{ 'has-err': !!tplErrs.timeout }">超时(秒)<input v-model.number="tplForm.timeout_sec" type="number" min="1" max="604800" :disabled="tplBusy"
                :aria-invalid="!!tplErrs.timeout" @input="delete tplErrs.timeout" />
                <span v-if="tplErrs.timeout" class="field-err" role="alert">{{ tplErrs.timeout }}</span>
              </label>
              <label>Webhook URL<input v-model="tplForm.webhook_url" :disabled="tplBusy" placeholder="留空 = 不回调" /></label>
            </div>
            <div class="modal-actions">
              <button v-if="tplEditing != null" type="button" class="btn-ghost" :disabled="tplBusy" @click="resetTplForm">改为新建</button>
              <span class="spacer" />
              <!-- 必填项为空不禁用：禁用会让 saveTemplate 里的必填校验永远触发不到，
                   各字段的 field-err 也就永远看不见。必填判定交给 saveTemplate()。 -->
              <button type="button" class="btn-primary" :disabled="tplBusy"
                @click="saveTemplate">
                {{ tplBusy ? '保存中…' : (tplEditing == null ? '创建模板' : '保存修改') }}
              </button>
            </div>
          </div>
        </div>
      </div>
      </Teleport>
    </template>
  </div>
</template>

<style scoped>
/* 弹窗取公共 .mask / .modal.wide.stack / .modal-head / .modal-close / .modal-actions；
   本页不再保留 .m-head / .m-desc / .m-acts 私有结构式样（与全站弹窗漂移） */

/* 编辑弹窗里的独立开关（不在 .row 内，保持横排） */
.switch-row { display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-13); color: var(--c-text-dim); cursor: pointer; user-select: none; }

/* 新建任务卡片：字段收进单排网格、启用开关作为表单一列、Webhook 测试按钮内嵌在 URL 字段。
   此前卡片实测 792px，把列表推到 y=934（首屏完全看不到任务）；目标压到 450px 内。 */
.cron-create { margin-bottom: 12px; }
.cron-create .sec-head { margin-bottom: 12px; }
/* 字段分两行（基础信息 / 回调与频率）。老版把 9 个字段挤成一行网格：
   固定列总和 1138px 已超 1440 档容器 1114px（实测页面横溢 79px），且 Webhook 事件
   只有 160px，三个勾选框（实测 46+66+56 + 间距 ≈ 176px）放不下一行，failure 掉第二行。 */
.cron-fields { display: flex; flex-direction: column; gap: 10px; }
.cron-row { display: grid; gap: 10px 12px; }
/* 基础行：命令是唯一弹性列（长串命令要能读全），其余按控件实宽给固定值 */
.cron-row.r1 { grid-template-columns: minmax(120px, 0.8fr) minmax(220px, 3fr) 76px 88px 172px; }
/* 回调行：URL 与执行频率弹性；事件列 200px 保证 start/success/failure 同一行 */
.cron-row.r2 { grid-template-columns: minmax(240px, 2.4fr) 76px 200px minmax(196px, 1.8fr); }
.cron-fields label { display: flex; flex-direction: column; gap: 4px; min-width: 0;
  font-size: var(--fs-12); color: var(--c-text-dim); }
/* 开关是 checkbox，不能套用普通输入框的 100% 宽 / 42px 高。 */
.cron-fields input:not([type='checkbox']) { width: 100%; height: 42px; }
/* 并发上限 select 与同排输入框等高；flex 列里必须显式 flex:none，避免被拉伸。 */
.cron-fields select { width: 100%; height: 42px; flex: none; min-width: 0; }
/* 启用开关与其他字段同构：字段名在上、控件在下（两段式），不横排。
   横排会少一行字段名，且开关中心比同行输入框中心高约 11px。 */
.cron-fields .enable-field .switch-wrap { height: 42px; display: inline-flex; align-items: center; }
/* 执行频率作为末列与其余字段同排；组件自带 margin 由网格 gap 取代。 */
.cron-fields .cron-sched { margin-bottom: 0; }
/* 创建/预览按钮固定落到字段下一行并左对齐。 */
.cron-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  align-self: flex-start; margin-top: 0; }
.preview-tip { margin-top: 8px; }
/* Webhook 测试按钮直接附着在上方 Webhook URL 输入框右侧，测的就是本任务要回调的地址；
   不再单独占一行、也不再让用户填第二遍地址。输入框吃掉剩余宽度，按钮与输入框同高。 */
.webhook-url-field { display: flex; align-items: center; gap: 6px; min-width: 0; }
.webhook-url-field input { flex: 1 1 auto; width: auto; min-width: 0; height: 42px; }
.webhook-test-btn { flex: 0 0 auto; height: 42px; padding: 0 8px; white-space: nowrap;
  font-size: var(--fs-12); }
/* Webhook 事件是三个平铺勾选框：字段名（legend）在上、控件在下，与相邻字段同高。 */
.webhook-events { min-width: 0; margin: 0; padding: 0; border: 0;
  font-size: var(--fs-12); color: var(--c-text-dim); }
.webhook-events legend { padding: 0 0 4px; }
.webhook-events label { display: inline-flex; flex-direction: row; align-items: center; gap: 3px;
  height: 42px; margin-right: 4px; white-space: nowrap; cursor: pointer; }
.webhook-events input[type='checkbox'] { width: auto; height: auto; flex: none; }
.edit-events { margin-top: 10px; }
.edit-events label { height: 38px; margin-right: 16px; }
/* 列表名称列下方的紧凑元信息：并发与 Webhook 都是真实落库字段，不用额外列宽。 */
.job-meta { display: block; margin-top: 3px; white-space: nowrap; }
.job-meta .badge { margin-right: 4px; padding: 0 5px; font-size: var(--fs-12); line-height: 16px; }

/* 任务表列宽：固定像素而非百分比——百分比在窄屏会把「命令」均摊到 37px。
   命令为唯一弹性列；上次执行/下次预览各自容两行，操作列容三个按钮不折行。 */
col.w-cjid { width: 118px; }
col.w-cjexpr { width: 116px; }
col.w-cjcmd { width: auto; }
col.w-cjuser { width: 72px; }
col.w-cjlast { width: 168px; }
col.w-cjnext { width: 140px; }
col.w-cjacts { width: 252px; }
/* 上次执行：时间戳与结果徽标分两行，行高不再被徽标文案撑成两种 */
.last-cell { white-space: normal; }
.last-time { display: block; font-variant-numeric: tabular-nums; }
.last-status { display: inline-block; margin-top: 3px; max-width: 100%; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; vertical-align: middle; }
/* 窄屏依次收掉次要列，把宽度让给命令（比把每列都压到读不出强）。 */
@media (max-width: 1360px) {
  /* 中等宽度：两行都仍放得下（r1 ≈ 632px / r2 ≈ 732px），固定列再收一档 */
  .cron-row.r1 { grid-template-columns: minmax(110px, 0.8fr) minmax(200px, 3fr) 72px 84px 166px; }
  .cron-row.r2 { grid-template-columns: minmax(220px, 2.4fr) 72px 200px minmax(180px, 1.8fr); }
}
@media (max-width: 1280px) {
  /* col 必须真正移除；只设 width:0 仍占一列，会让后面的 th/td 整体错位一列 */
  col.w-cjuser, th.col-opt, td.col-opt { display: none; }
}
@media (max-width: 1240px) {
  /* ⚠ 必须带 .r1/.r2：基础与 1360 档写的是 .cron-row.r1/.r2（0,2,0），
     只写 .cron-row（0,1,0）会被压掉，窄屏仍按 5/4 列排（实测 1024 下事件列仍折行）。 */
  .cron-row.r1, .cron-row.r2 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 1100px) {
  col.w-cjnext, th.col-next, td.col-next { display: none; }
  .cron-row.r1, .cron-row.r2 { grid-template-columns: minmax(0, 480px); }
}
/* 提交执行后的「去任务中心」链接：与提示文案同基线、主色可点 */
.note-link { margin-left: 10px; color: var(--c-primary); font-weight: 600; text-decoration: none; }
.note-link:hover { text-decoration: underline; }

/* 执行历史弹窗：四列固定 px（不百分比，窄屏由弹窗横向滚动兜底）；
   td 保持 table-cell，横排用 nowrap + margin，不用 display:flex。 */
.history-table { width: 100%; table-layout: fixed; }
.history-table th, .history-table td { padding: 7px 8px; }
col.w-hstart { width: 186px; }
col.w-hstate { width: 170px; }
col.w-hdur { width: 96px; }
col.w-hact { width: auto; }

/* ───────── 任务模板 ───────── */
/* 模板栏是「前置动作」不是表单字段：单行 inline 排布，压掉全局 select 的 100% 宽。 */
.tpl-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding-bottom: 8px; margin-bottom: 10px; border-bottom: 1px dashed var(--c-border); }
.tpl-pick { display: flex; flex-direction: row; align-items: center; gap: 8px;
  font-size: var(--fs-13); color: var(--c-text-dim); }
.tpl-pick select { width: auto; min-width: 200px; max-width: 100%; height: 34px; }
.tpl-note { font-size: var(--fs-13); color: var(--c-text-dim); flex: 1 1 200px; min-width: 0; }
/* 「管理模板」单独靠右，换行也靠右 */
.tpl-manage { margin-left: auto; white-space: nowrap; }
.tpl-empty { margin: 0 0 10px; font-size: var(--fs-13); color: var(--c-text-dim); }
.tpl-empty .link-btn { padding: 0; border: 0; background: none; color: var(--c-primary);
  font: inherit; font-weight: 600; cursor: pointer; }
.tpl-empty .link-btn:hover { text-decoration: underline; }

/* 模板列表：一行一个，名称与说明同排（说明可截断），副行放表达式/用户/超时 */
.tpl-list { display: flex; flex-direction: column; gap: 6px; margin-bottom: 4px; }
.tpl-item { display: flex; align-items: center; gap: 8px; padding: 8px 10px;
  border: 1px solid var(--c-border); border-radius: var(--r-sm, 8px); }
.tpl-item.is-editing { border-color: var(--c-primary); background: var(--c-primary-soft); }
.tpl-item-main { flex: 1 1 auto; min-width: 0; }
.tpl-item-name { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.tpl-item-name .mono { font-weight: 600; }
.tpl-item-desc { font-size: var(--fs-13); color: var(--c-text-dim);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tpl-item-sub { font-size: var(--fs-13); color: var(--c-text-dim); margin-top: 2px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.danger-ghost:hover:not(:disabled) { color: var(--c-danger); border-color: var(--c-danger); }
/* 表单与列表之间留出呼吸空间 */
.tpl-form { margin-top: 12px; }
</style>
