<script setup lang="ts">
/**
 * 数据库管理。
 *
 * 能力边界：连接管理 + 备份任务 + **只读浏览**（库→表→行预览，分页）
 * + **只读 SQL 控制台**（仅 SQLite 与 PostgreSQL 有服务端只读护栏）。
 *
 * 关于 SQL 控制台：此前刻意不提供 Web SQL 终端（怕它变成任意写库的入口）。
 * 现在提供的是**只读**版本，且"只读"不靠前端判断——后端有服务端物理护栏：
 * SQLite 以只读模式打开连接，PG 把会话设成 `default_transaction_read_only=on`，
 * 写语句在数据库侧就失败。能不能开控制台由后端 `readonly_sql` 能力位下发，
 * 前端**不得**用 `engine === 'sqlite'` 自己猜：后端加了护栏而前端没跟上，
 * 用户就白白用不上已能用的功能（置灰是前端单方面的承诺，后端没有任何东西
 * 阻止它失效）。MySQL 没有等价护栏，后端诚实 501。
 *
 * 引擎差异：SQLite 为面板内建引擎；其余引擎需本机安装对应客户端。缺客户端的连接由
 * 后端标记 `client_ready=false`，此处置灰。注意它**不代表连接可达**——只表示本机
 * 有没有 psql/mysqldump/mongosh 这类工具。
 * 引擎清单、默认端口/账号、能力位全部来自后端 `/db/engines`，本文件不持有副本。
 */
import { ref, onMounted, computed, watch } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useModal } from '@/composables/useModal'
import { useAsync } from '@/composables/useAsync'
import { focusCreateCard } from '@/composables/emptyStateCta'
import { useAuthStore } from '@/stores/auth'
import { CAP } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import HintTip from '@/components/HintTip.vue'
import Icon from '@/components/Icon.vue'
import HelpBtn from '@/components/HelpBtn.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import SqlConsole from '@/components/SqlConsole.vue'
import { toast } from '@/composables/useToast'
import InlineRemark from '@/components/InlineRemark.vue'
import HelpDrawer from '@/components/HelpDrawer.vue'
import TabBar from '@/components/TabBar.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import TablePager from '@/components/TablePager.vue'
import SortTh from '@/components/SortTh.vue'
import { useTableControls, type SortColumn } from '@/composables/useTableControls'
import { matchFields } from '@/composables/listSearch'
import {
  dbCrumbs, dbHint, dbLevel, defaultSchema, hasSchemaLayer, resolveInitialDb, tableOptionLabel,
  type DbLevelInput, type DbSchemaNode,
} from '@/composables/dbBrowsePath'

interface Conn {
  id: number; name: string; engine: string; host: string | null
  port: number | null; default_db: string | null; client_ready: boolean; has_password: boolean
  /**
   * 只读 SQL 控制台是否开放（**后端下发的能力位**，前端唯一依据）。
   * 与 client_ready 不是同一个问题：它回答"有没有服务端物理只读护栏"，
   * 前者回答"外部客户端在不在"。MySQL 两者答案不同——客户端可能有、护栏没有。
   */
  readonly_sql: boolean
  /** 对象说明（备注，022）：≤500 字，随连接列表返回，空串 = 无 */
  remark: string
}
/**
 * 表对象。`kind` 区分表与视图（后端 `DbTable.kind` 下发）——
 * 视图也是可预览对象，所以「有 1 个视图、0 张表」不该被判成空库；
 * 而 `rows` 取不到时后端**如实**给 -1，绝非"负数行"，渲染前必须转换
 * （见 composables/dbBrowsePath.ts 的 `tableOptionLabel`）。
 */
/**
 * 引擎元数据由后端 `/db/engines` 下发，是本页引擎清单/默认值/能力位的唯一事实源。
 * 前端**不得**再硬编码下拉项，也不得写 `mysql ? 3306 : 5432` 这类二元三元——
 * 第 4 个引擎到来时那种写法会静默选错默认值，而 tsc/构建/单测全绿。
 */
interface EngineOption {
  key: string; label: string
  default_port: number | null; default_user: string | null
  external: boolean; user_required: boolean
  client_ready: boolean; readonly_sql: boolean
  artifact_ext: string; schema_label: string
}
interface DbTableInfo { name: string; rows: number; engine: string | null; kind?: 'table' | 'view' }
interface RowsData { columns: string[]; rows: (string | null)[][]; page: number; total: number }

// 浏览数据表时的每页条数（可切换，回传到后端 page_size）；默认 50 沿用历史值
const browseSize = ref(50)

const auth = useAuthStore()
const conns = ref<Conn[]>([])
const engines = ref<EngineOption[]>([])
/** 取引擎元数据；未命中时返回 undefined，调用处用可选链兜底而非猜引擎 */
function engineOpt(key: string): EngineOption | undefined {
  return engines.value.find(e => e.key === key)
}
/** 是否本地文件型引擎（唯一特例 SQLite）：判据来自后端的 external，不是引擎名查表 */
function isLocalEngine(key: string): boolean { return engineOpt(key)?.external === false }
/** 显示名：未加载/未知时原样显示 key，不冒充某个已知引擎 */
function engineLabel(key: string): string { return engineOpt(key)?.label ?? key }

// ── 连接表：排序 + 分页（项目规范）──
// 名称/备注/引擎/主机/库按展示文本比；「客户端」徽标按就绪与否比（缺客户端的排前，
// 便于先处理不能用的连接）。浏览数据表**不接**：列由后端动态下发、数据按 offset/limit
// 服务端分页，前端连列名都不固定，无法定义排序比较函数。
const connSortCols: SortColumn<Conn>[] = [
  { key: 'name', dir: 'asc', compare: (a, b) => a.name.localeCompare(b.name) },
  { key: 'remark', dir: 'asc', compare: (a, b) => (a.remark ?? '').localeCompare(b.remark ?? '') },
  { key: 'engine', dir: 'asc', compare: (a, b) => a.engine.localeCompare(b.engine) },
  { key: 'host', dir: 'asc', compare: (a, b) => `${a.host ?? ''}:${a.port ?? ''}`.localeCompare(`${b.host ?? ''}:${b.port ?? ''}`) },
  { key: 'db', dir: 'asc', compare: (a, b) => (a.default_db ?? '').localeCompare(b.default_db ?? '') },
  { key: 'client', dir: 'asc', compare: (a, b) => Number(a.client_ready) - Number(b.client_ready) },
]
// 连接表本地检索：名称 / 备注 / 引擎 / 主机:端口 / 库或文件都是表里可见的字段。
// 只作用于连接列表；「数据浏览」页签的表由后端动态下发列且服务端分页，不在此列。
const q = ref('')
const filteredConns = computed(() => conns.value.filter(c => matchFields(q.value, [
  c.name, c.remark, c.engine, `${c.host ?? ''}:${c.port ?? ''}`, c.default_db,
])))
const {
  size: connSize, page: connPage, pageCount: connPageCount, pageRows: connRows, total: connTotal,
  sortDir: connSortDir, toggleSort: toggleConnSort, changeSize: changeConnSize,
  gotoPage: gotoConnPage, isSorted: isConnSorted,
} = useTableControls<Conn>({
  rows: filteredConns, defaultSize: 100, defaultSort: { key: 'name', dir: 'asc' },
  columns: connSortCols, persistKey: 'databases.conns',
})
/** 改搜索词回第一页 */
watch(q, () => { connPage.value = 1 })
const { error, loading, run } = useAsync()
const busy = ref(false)
/** 帮助抽屉（A6）：页面头部「?」打开，承载引擎差异与能力边界的完整说明 */
const helpOpen = ref(false)
/** 打开 SQL 控制台的连接（null = 关闭） */
const sqlConn = ref<Conn | null>(null)
/** 数据浏览空态里选的连接 id。用字符串承接 <select> 的 value，避免 .number 把空串转成 NaN。 */
const browsePickId = ref('')
const browsePick = computed(() => conns.value.find(c => String(c.id) === browsePickId.value))
const canBrowsePick = computed(() => !!browsePick.value?.client_ready)

// 页签：连接管理（登记/列表/备份/恢复）为默认签；库→表→行浏览与只读 SQL 控制台
// 内容深、操作多级，独立成签。用 v-show 承载，切回时下钻层级与查询结果不丢。
type DbTab = 'conns' | 'data'
const tab = ref<DbTab>('conns')
const DB_TABS: { value: DbTab; label: string; icon: string }[] = [
  { value: 'conns', label: '连接管理', icon: 'database' },
  { value: 'data', label: '数据浏览', icon: 'search' },
]
function setTab(v: string) { tab.value = v as DbTab }
/** 空表单。默认引擎取后端下发列表首项（SQLite）；口令后端 AES 加密、永不回显。 */
function emptyForm() {
  return { name: '', engine: engines.value[0]?.key ?? 'sqlite', host: '127.0.0.1', port: '', user: '', password: '', default_db: '' }
}
const form = ref(emptyForm())

/** 成功类提示走独立通道（此前备份成功却写 error，被渲染成红色错误条）。 */

async function load() {
  await run(
    async () => {
      // 引擎元数据与连接列表同源加载：下拉、默认端口/账号、能力位全部来自后端，
      // 前端不再持有任何引擎清单副本。
      const [list, meta] = await Promise.all([
        api.get<Conn[]>(API.db.connections()),
        api.get<{ engines: EngineOption[] }>(API.db.engines()),
      ])
      conns.value = list
      engines.value = meta.engines
      // 空态选择器默认落在第一个客户端就绪的连接；刷新后仍有效的选择不覆盖。
      if (!list.some(c => String(c.id) === browsePickId.value)) {
        browsePickId.value = String(list.find(c => c.client_ready)?.id ?? '')
      }
    },
    (e) => { conns.value = []; engines.value = []; error.value = errorText(e) },
  )
}
onMounted(load)

const canManage = computed(() => auth.enabled(CAP.DBMS_MANAGE, 'db.manage'))

async function create() {
  busy.value = true; error.value = ''
  const ext = !isLocalEngine(form.value.engine)
  // P2：外部引擎端口范围校验（仅当填写了端口时；留空走后端默认端口）
  if (ext && form.value.port !== '' && form.value.port != null) {
    const p = Number(form.value.port)
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      error.value = '端口需为 1-65535 之间的整数'
      busy.value = false
      return
    }
  }
  try {
    await api.post(API.db.connections(), {
      name: form.value.name, engine: form.value.engine,
      host: form.value.host || undefined, default_db: form.value.default_db || undefined,
      // 此前漏发 port/user/password：远端连接建出来必然不可用，且无编辑入口无法补救
      port: ext && form.value.port ? Number(form.value.port) : undefined,
      user: ext && form.value.user ? form.value.user : undefined,
      password: ext && form.value.password ? form.value.password : undefined,
    })
    form.value = emptyForm()
    toast('连接已创建')
    load()
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}

// ── 编辑 / 删除连接（PATCH/DELETE /db/connections/{id}）──
// username/password 列表不回显（后端只回 has_password）→ 编辑态留空 = 不修改
const editTarget = ref<Conn | null>(null)
const editForm = ref(emptyForm())
const editSaving = ref(false)
const editError = ref('')
const delTarget = ref<Conn | null>(null)

// 编辑连接弹窗统一行为：Esc + Tab 焦点陷阱 + 打开聚焦 + 关闭后焦点返还。
// 与恢复弹窗各有独立栈身份，互不抢 Esc；恢复弹窗仍走原有 closeRestore。
const editBox = ref<HTMLElement | null>(null)
const { close: closeEdit } = useModal(() => !!editTarget.value, editBox, () => { editTarget.value = null })

function openEdit(c: Conn) {
  editTarget.value = c
  editError.value = ''
  // 每次打开都清掉上次的自检结果：留着上一条连接的「正常 82ms」会被当成这条连接的
  editTest.value = null
  editForm.value = {
    name: c.name, engine: c.engine, host: c.host ?? '127.0.0.1',
    port: c.port != null ? String(c.port) : '', user: '', password: '',
    default_db: c.default_db ?? '',
  }
}

async function saveEdit() {
  const c = editTarget.value; if (!c) return
  const ext = !isLocalEngine(editForm.value.engine)
  if (ext && editForm.value.port !== '' && editForm.value.port != null) {
    const p = Number(editForm.value.port)
    if (!Number.isInteger(p) || p < 1 || p > 65535) { editError.value = '端口需为 1-65535 之间的整数'; return }
  }
  editSaving.value = true; editError.value = ''
  try {
    await api.patch(API.db.conn(c.id), {
      name: editForm.value.name, engine: editForm.value.engine,
      host: editForm.value.host || undefined, default_db: editForm.value.default_db || undefined,
      port: ext && editForm.value.port ? Number(editForm.value.port) : undefined,
      // user/password 留空 = 不修改（后端缺省保留现值）
      user: ext && editForm.value.user ? editForm.value.user : undefined,
      password: ext && editForm.value.password ? editForm.value.password : undefined,
    })
    closeEdit()
    toast('连接已更新')
    load()
  } catch (e) { editError.value = errorText(e) }
  finally { editSaving.value = false }
}

async function doDel() {
  const c = delTarget.value; delTarget.value = null
  if (!c) return
  try {
    await api.del(API.db.conn(c.id))
    toast(`已删除连接 ${c.name}`)
    load()
  } catch (e) { error.value = errorText(e) }
}

async function backup(c: Conn) {
  busy.value = true; error.value = ''
  try {
    const r = await api.post<{ task_id: number }>(API.db.backup(c.id), {
      id: c.id, out: `backup-${c.name}-${Date.now()}.sql`,
    })
    toast(`已提交备份任务 #${r.task_id}（请在任务面板查看）`)
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}

/** 对象说明（备注，022）：内联保存。conn 传 id（后端 id / name 双解析）；
 *  失败由 InlineRemark 就地展示，不弹窗、不翻页。 */
async function saveRemark(c: Conn, v: string) {
  await api.patch(API.db.remark(c.id), { remark: v })
  c.remark = v
}

// ── 连通性自检（POST /db/test-connection）──
//
// 一条最小语句（SELECT 1 / PING）真的连一次。`client_ready` 只说本机装了客户端，
// 不代表连接可达——那句边界就写在列表徽标的 title 里。这个功能给用户一个
// 低成本的验证手段：建好连接后当场确认口令/网络/权限，而不是等备份失败。
//
// 三个入口：列表行（已存连接，只需 id）、新增卡（无 id，按表单值）、编辑弹窗
// （id + 表单值：改了口令/主机就测新值；口令留空时后端沿用已存密文）。
//
// ⚠️ 成败由后端 `data.ok` 表达（连接失败也是 HTTP 200）：这里不能按 HTTP 状态
// 判成败，否则「连不上」会被当成系统故障，页面红条一盖就看不清原因。
type TestState =
  | { status: 'testing' }
  | { status: 'ok'; ms: number }
  | { status: 'fail'; msg: string }
const connTests = ref<Record<number, TestState>>({})
const createTest = ref<TestState | null>(null)
const editTest = ref<TestState | null>(null)

/** 前端超时比后端命令超时（20s）长：默认 15s 会先于后端失败，白白拿到"请求超时"。 */
const TEST_TIMEOUT_MS = 30_000

async function runTest(payload: Record<string, unknown>): Promise<TestState> {
  try {
    const r = await api.post<{ ok: boolean; latency_ms: number; error?: string }>(
      API.db.testConnection(), payload, { signal: AbortSignal.timeout(TEST_TIMEOUT_MS) },
    )
    return r.ok
      ? { status: 'ok', ms: r.latency_ms }
      : { status: 'fail', msg: r.error || '连接失败' }
  } catch (e) {
    // 4xx（参数非法/权限/平台不支持）走这里；errorText 会取 detail.reason
    return { status: 'fail', msg: errorText(e) }
  }
}

/** 表单 → 请求体。与 create/saveEdit 的提交口径一致：空串不发（后端把空串视同未填）。 */
function formTestPayload(f: typeof form.value) {
  const ext = !isLocalEngine(f.engine)
  return {
    engine: f.engine,
    host: ext ? (f.host || undefined) : undefined,
    port: ext && f.port ? Number(f.port) : undefined,
    user: ext && f.user.trim() ? f.user.trim() : undefined,
    password: ext && f.password ? f.password : undefined,
    default_db: f.default_db || undefined,
  }
}

/** 按钮文案：结果就地反馈在按钮上，不额外占一行、不搅动表格列宽。 */
function testLabel(s: TestState | null | undefined): string {
  if (!s) return '测试'
  if (s.status === 'testing') return '测试中…'
  return s.status === 'ok' ? `正常 ${s.ms}ms` : '连接失败'
}

/** 悬停看完整原因（按钮只有几个字放不下 stderr）。 */
function testTitle(s: TestState | null | undefined, idle: string): string {
  if (!s) return idle
  if (s.status === 'fail') return s.msg
  if (s.status === 'ok') return `连通，耗时 ${s.ms} ms`
  return '正在连接…'
}

async function testConn(c: Conn) {
  connTests.value[c.id] = { status: 'testing' }
  const s = await runTest({ id: c.id })
  connTests.value[c.id] = s
  // 失败原因可能是一整段 stderr：按钮 title 只能悬停看，再弹一条可读的 toast
  if (s.status === 'fail') toast(`「${c.name}」${s.msg}`, 'err')
}

async function testCreateForm() {
  createTest.value = { status: 'testing' }
  const s = await runTest(formTestPayload(form.value))
  createTest.value = s
  if (s.status === 'fail') toast(s.msg, 'err')
}

async function testEditForm() {
  const c = editTarget.value
  if (!c) return
  editTest.value = { status: 'testing' }
  const s = await runTest({ id: c.id, ...formTestPayload(editForm.value) })
  editTest.value = s
  if (s.status === 'fail') toast(s.msg, 'err')
}

// ── 恢复（高危，覆盖当前库）──
const restoreTarget = ref<Conn | null>(null)
/** 恢复弹窗内的错误位：失败必须显示在遮罩之内，页面级 error 会被 .mask 挡住 */
const restoreError = ref('')
const restoreForm = ref({ file: '', confirm: '' })

function openRestore(c: Conn) {
  error.value = ''
  restoreForm.value = { file: '', confirm: '' }
  restoreError.value = ''
  restoreTarget.value = c
}

// 恢复弹窗统一行为：Esc 关闭 + 焦点陷阱（审计 U1）
const restoreBox = ref<HTMLElement | null>(null)
// 统一关闭出口：X / 点遮罩 / 取消按钮 / Esc 都走它（离场动画 + 焦点返还）
const { close: closeRestore } = useModal(() => !!restoreTarget.value, restoreBox, () => { restoreTarget.value = null; restoreError.value = '' })

async function doRestore() {
  const c = restoreTarget.value; if (!c) return
  busy.value = true; error.value = ''; restoreError.value = ''
  try {
    const r = await api.post<{ task_id?: number }>(API.db.restore(c.id), {
      file: restoreForm.value.file.trim(),
      confirm_token: restoreForm.value.confirm,
    })
    toast(r.task_id ? `已提交恢复任务 #${r.task_id}（请在任务面板查看）` : '恢复完成')
    restoreTarget.value = null
  } catch (e) { restoreError.value = errorText(e) }
  finally { busy.value = false }
}

// ── 只读浏览：连接 → 库 →（schema）→ 表 → 行预览 ──
//
// 「库」的下一级在各引擎里不是同一种东西（MySQL/MariaDB 下直接是表；PG 下是 schema；
// SQLite 的「库」其实是文件里的 catalog），所以 `schemas` 是**后端如实回答的结果**，
// 空数组 = 该引擎没有这一层，而不是「这一层是空的」。层级判定与文案见
// composables/dbBrowsePath.ts（那边有测试钉住"每层说每层的话"）。
//
// `tablesLoading` 单独存在的原因：`tables` 为空既可能是「真没有」也可能是「还没查回来」
// 这两种情况该说的话完全不同，共用一个判据就会出现"刚点进去闪一下空库再变成有表"。
const browse = ref<{
  conn: Conn
  dbs: string[]
  db: string
  schemas: DbSchemaNode[]
  schema: string
  tables: DbTableInfo[]
  tablesLoading: boolean
  table: string
  data: RowsData | null
} | null>(null)

/** 浏览分页的总页数（依赖当前表的总行数与每页条数） */
const browsePageCount = computed(() =>
  browse.value?.data ? Math.max(1, Math.ceil(browse.value.data.total / browseSize.value)) : 1)

/** 导出进行中：置灰按钮，避免连点产生多个 object URL 与重复下载 */
const exporting = ref(false)

// 层级判定输入集中一处：模板里不再写 `browse.db && browse.tables.length === 0` 这类
// 复合表达式——那正是「点哪一层都说无表」的来源。
const browseInput = computed<DbLevelInput>(() => {
  const b = browse.value
  if (!b) return { db: '', schemas: [], schema: '', tables: [], tablesLoading: false }
  return {
    db: b.db, schemas: b.schemas, schema: b.schema,
    tables: b.tables, tablesLoading: b.tablesLoading,
  }
})
const bLevel = computed(() => dbLevel(browseInput.value))
const bHint = computed(() =>
  browse.value ? dbHint(bLevel.value, browseInput.value, browse.value.conn.engine) : null)
const bCrumbs = computed(() => dbCrumbs(browseInput.value))

let browseSeq = 0
async function openBrowse(c: Conn) {
  error.value = ''
  tab.value = 'data'
  const seq = ++browseSeq
  browse.value = {
    conn: c, dbs: [], db: '', schemas: [], schema: '',
    tables: [], tablesLoading: false, table: '', data: null,
  }
  try {
    const dbs = await api.get<string[]>(API.db.databases(c.id))
    if (seq !== browseSeq || !browse.value) return
    browse.value.dbs = dbs ?? []
    // 「当前库」就是连接的 default_db（SQL 控制台走的也是它）。命中清单才自动下钻，
    // 否则保留「选择库…」让人手选——不猜一个库，猜错了看到的是别的库的数据。
    const initial = resolveInitialDb(isLocalEngine(c.engine), c.default_db, browse.value.dbs)
    if (initial) await pickDb(initial)
  } catch (e) { if (seq === browseSeq) error.value = errorText(e) }
}

/** 从空态的连接选择器进入浏览（与列表行的「浏览」共用同一入口） */
function startBrowseFromPicker() {
  const c = browsePick.value
  if (!c?.client_ready || busy.value) return
  void openBrowse(c)
}

/** 选库：清空所有下游状态，再按该库**重新**查下一级与表清单 */
async function pickDb(db: string) {
  const b = browse.value; if (!b) return
  const seq = ++browseSeq
  b.db = db
  b.schemas = []; b.schema = ''
  b.tables = []; b.table = ''; b.data = null
  b.tablesLoading = true
  try {
    const schemas = await api.get<DbSchemaNode[]>(API.db.schemas(b.conn.id, db))
    if (seq !== browseSeq) return   // 已切到别的库，丢弃本次 schema
    b.schemas = schemas ?? []
    // 有 schema 层时**自动选中可预览的第一个**（PG 恒为 public）。原因见 defaultSchema 注释：
    // tables() 本来就只读 public，界面停在"未选"与事实不符。
    b.schema = defaultSchema(b.schemas)
  } catch (e) { if (seq === browseSeq) error.value = errorText(e) }
  await loadTables()
}

/** 选 schema（仅 PG 有这一层）：换 schema 必须重查表，否则表清单还是上一个 schema 的 */
async function pickSchema(schema: string) {
  const b = browse.value; if (!b) return
  b.schema = schema
  b.table = ''; b.data = null
  await loadTables()
}

async function loadTables() {
  const b = browse.value; if (!b || !b.db) return
  const seq = ++browseSeq
  const connId = b.conn.id, db = b.db
  b.tablesLoading = true
  try {
    const tables = await api.get<DbTableInfo[]>(API.db.tables(connId, db))
    if (seq !== browseSeq) return   // 已切库/切 schema，丢弃本次表清单
    b.tables = tables ?? []
  } catch (e) { if (seq === browseSeq) { error.value = errorText(e); b.tables = [] } }
  finally { if (seq === browseSeq) b.tablesLoading = false }
}

function changeBrowseSize(n: number) {
  browseSize.value = n
  if (browse.value?.table) pickTable(browse.value.table, 1)
}
async function pickTable(table: string, page = 1) {
  const b = browse.value; if (!b || !table) { if (b) b.data = null; return }
  const seq = ++browseSeq
  const connId = b.conn.id, db = b.db
  b.table = table
  const url = `${API.db.rows(connId, db, table)}?page=${page}&page_size=${browseSize.value}`
  try {
    const data = await api.get<RowsData>(url)
    if (seq !== browseSeq) return   // 已翻到别的页/表，丢弃本次结果
    b.data = data
  } catch (e) { if (seq === browseSeq) { error.value = errorText(e); b.data = null } }
}

function closeBrowse() { browseSeq++; browse.value = null; tab.value = 'conns' }

/** 导出当前表为 CSV。
 *
 * 走 `api.download` 拿 Blob 再用 object URL 触发下载，**不走 `window.open`**：
 * 后者拿不到 4xx 的响应体，后端超限时那句"请用 SQL 控制台加 WHERE 收窄"
 * 就白写了——用户只会看到浏览器下载了一个文件或什么也没发生。
 * 单次请求、错误可见，代价是要自己管 object URL 的释放。 */
async function exportCsv() {
  const b = browse.value
  if (!b || !b.table) return
  exporting.value = true
  try {
    const blob = await api.download(API.db.exportCsv(b.conn.id, b.db, b.table))
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${b.table}.csv`
    a.click()
    // 立即回收：留着会钉住整个 Blob 直到页面卸载
    URL.revokeObjectURL(a.href)
  } catch (e) {
    // 表级动作失败回页面级 error（与列表行的错误归位一致，不另起一处）
    error.value = errorText(e)
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <div>
    <EmptyState v-if="!auth.supported(CAP.DBMS_MANAGE)"
      title="未检测到可用的数据库引擎"
      hint="SQLite 为内建引擎；其余引擎需本机安装对应客户端工具"
      :reason="auth.capabilities[CAP.DBMS_MANAGE]?.reason ?? undefined" />

    <template v-else>
      <div class="tabs-row"><TabBar :tabs="DB_TABS" :model-value="tab" @change="setTab" /></div>
      <p v-if="error" class="err" role="alert">{{ error }}<button class="btn-ghost btn-sm err-retry" type="button" @click="load">重试</button></p>

      <div class="tab-pane" v-show="tab === 'conns'">
      <section class="card" id="db-create-card">
        <!-- 说明按钮挂在常驻的新增卡上：列表卡在零连接时不渲染，挂上去会随空列表消失 -->
        <div class="sec-head">
          <Icon name="database" :size="16" /> 新增连接
          <span class="spacer" />
          <HelpBtn title="数据库说明" aria-label="数据库说明" :expanded="helpOpen" @click="helpOpen = true" />
        </div>
        <div class="row">
          <label>名称<input v-model="form.name" placeholder="myapp" /></label>
          <label>引擎
            <!-- 选项/默认值来自后端 /db/engines：新增引擎无须改前端 -->
            <select v-model="form.engine">
              <option v-for="e in engines" :key="e.key" :value="e.key">{{ e.label }}</option>
            </select>
          </label>
          <label>主机<input v-model="form.host" :disabled="isLocalEngine(form.engine)" /></label>
          <template v-if="!isLocalEngine(form.engine)">
            <label>端口<input v-model="form.port" inputmode="numeric"
              :placeholder="engineOpt(form.engine)?.default_port?.toString()" /></label>
            <label>用户名
              <span v-if="engineOpt(form.engine)?.user_required" style="color:var(--c-danger);margin-left:2px"
                :title="`${engineLabel(form.engine)} 连接必须指定账号`">*</span>
              <input v-model="form.user" autocomplete="off"
                :placeholder="engineOpt(form.engine)?.default_user ?? undefined" /></label>
            <label>口令<input v-model="form.password" type="password" autocomplete="new-password" /></label>
          </template>
          <label>{{ isLocalEngine(form.engine) ? '数据库文件' : '库名' }}
            <input v-model="form.default_db" :placeholder="isLocalEngine(form.engine) ? '/path/to/app.db' : 'myapp'" />
          </label>
          <button class="btn-ghost btn-test" type="button"
            :disabled="busy || createTest?.status === 'testing'
              || (!!engineOpt(form.engine)?.user_required && !form.user.trim())"
            :title="testTitle(createTest, '用当前表单里的参数连一次，不保存')"
            @click="testCreateForm">{{ testLabel(createTest) }}</button>
          <button class="btn-primary" :disabled="!canManage || busy || !form.name || (!!engineOpt(form.engine)?.user_required && !form.user.trim())" @click="create">添加</button>
        </div>
      </section>

      <!-- 完整说明收进帮助抽屉（A6）：能力边界不再铺在页面上；「?」在「新增连接」卡头 -->
      <HelpDrawer :open="helpOpen" title="数据库说明" @close="helpOpen = false">
        <p>面板支持 SQLite、MySQL、MariaDB、PostgreSQL、MongoDB、Redis、SQL Server、Oracle、ClickHouse 九种引擎。SQLite 为内建引擎，其余需本机安装对应客户端工具。各引擎的浏览、只读 SQL 与备份恢复能力不同，面板按实际可用性标注。出于安全考虑，面板不提供写入数据的入口。</p>
        <h4>关于只读</h4>
        <p>SQL 控制台只接受查询语句，写操作由<b>数据库本身</b>拒绝，而非仅靠界面限制。少数不影响数据的管理语句可能不受此约束，控制台内会如实标注。</p>
        <h4>客户端就绪不等于连接可用</h4>
        <p>「客户端」列只表示本机是否装有对应工具，<b>不代表目标库一定连得上</b>；能否连接以实际操作结果为准。</p>
      </HelpDrawer>

    <!-- 首屏必须先给骨架：此前本页 `useAsync()` 只解构了 `{ error, run }`，
         请求还在飞就渲染了「暂无…」空态（带 CTA），数据到达后整块跳变；
         且加载失败时列表区与空列表长得一样，用户分不清是"没有"还是"没加载出来"。 -->
      <div v-if="loading && !conns.length" class="skeleton box" />
      <div v-else-if="conns.length" class="card flush toolbar-card">
        <div class="card-toolbar">
          <span class="count">
            <template v-if="q.trim()">找到 {{ filteredConns.length }} / 共 {{ conns.length }} 个连接</template>
            <template v-else>共 {{ conns.length }} 个连接</template>
          </span>
          <span class="spacer" />
          <input v-model="q" class="filter" type="search" autocomplete="off" placeholder="搜索名称 / 主机 / 库…"
            aria-label="搜索数据库连接" />
          <button v-if="q" class="btn-ghost btn-sm" type="button" title="清空搜索" @click="q = ''">清空</button>
          <RefreshBtn :disabled="busy" sm @click="load" />
        </div>
        <!-- 横滚只发生在表格上：卡片已改 overflow:hidden，否则窄屏横滚会把工具条一起带走 -->
        <div class="t-scroll">
        <table class="fixed db-conns" v-table-nav>
          <!-- 列宽同站点表范式：库/文件为唯一弹性列（width:auto）吸收余量；
               操作列 270px 容下浏览/SQL/备份/恢复 4 个带文字按钮；
               备注列（022）固定 170px，ellipsis + title 兜长文。客户端列次要，窄屏隐藏。 -->
          <colgroup>
            <col class="w-dbname" /><col class="w-dbremark" /><col class="w-dbeng" /><col class="w-dbhost" /><col class="w-dbdb" /><col class="w-dbcli" /><col class="w-dbacts" />
          </colgroup>
          <thead><tr>
            <SortTh label="名称" :active="isConnSorted('name')" :dir="connSortDir" @sort="toggleConnSort('name')" />
            <SortTh class="col-opt" label="备注" :active="isConnSorted('remark')" :dir="connSortDir" @sort="toggleConnSort('remark')" />
            <SortTh label="引擎" :active="isConnSorted('engine')" :dir="connSortDir" @sort="toggleConnSort('engine')" />
            <SortTh label="主机" :active="isConnSorted('host')" :dir="connSortDir" @sort="toggleConnSort('host')" />
            <SortTh label="库 / 文件" :active="isConnSorted('db')" :dir="connSortDir" @sort="toggleConnSort('db')" />
            <SortTh class="col-opt" label="客户端" :active="isConnSorted('client')" :dir="connSortDir" @sort="toggleConnSort('client')" />
            <th />
          </tr></thead>
          <tbody>
            <tr v-for="c in connRows" :key="c.id">
              <td class="ellipsis" :title="c.name">{{ c.name }}</td>
              <td class="remark-cell col-opt">
                <InlineRemark :model-value="c.remark" :editable="canManage"
                  :saver="(v) => saveRemark(c, v)" />
              </td>
              <td>{{ engineLabel(c.engine) }}</td>
              <td class="mono">{{ c.host ?? '—' }}{{ c.port ? ':' + c.port : '' }}</td>
              <td class="dim mono ellipsis" :title="c.default_db ?? ''">{{ c.default_db ?? '—' }}</td>
              <td>
                <!-- 该字段只代表「外部客户端有无安装」，不代表连接可达。
                     旧文案「可用」会让用户在绿色徽标下点备份然后失败，且无从归因。 -->
                <span class="badge" :class="c.client_ready ? 'badge-ok' : 'badge-warn'"
                      :title="c.client_ready
                        ? '已安装所需客户端工具；不代表此连接可以连通（口令/网络/权限要在操作时才验证）'
                        : '未安装该引擎所需的客户端工具，相关操作已置灰'">
                  {{ c.client_ready ? '客户端就绪' : '缺客户端' }}
                </span>
              </td>
              <td class="nowrap acts">
                <!-- 自检放操作列之首：它无副作用、可按需重复，且结果就地反馈在按钮上
                     （成功显示耗时，失败显示「连接失败」+ 悬停看原因）。 -->
                <button class="btn-ghost btn-sm btn-test"
                  :disabled="!c.client_ready || busy || connTests[c.id]?.status === 'testing'"
                  :title="testTitle(connTests[c.id], c.client_ready ? '真的连一次，验证口令 / 网络 / 权限' : '该引擎缺少客户端工具，无法测试')"
                  @click="testConn(c)">{{ testLabel(connTests[c.id]) }}</button>
                <button class="btn-ghost btn-sm" :disabled="!c.client_ready || busy"
          :title="c.client_ready ? '' : '该引擎缺少客户端工具，无法浏览'" @click="openBrowse(c)"><Icon name="search" :size="13" /> 浏览</button>
                <button
                  class="btn-ghost btn-sm"
                  :disabled="busy || !c.readonly_sql"
                  :title="c.readonly_sql ? '执行只读查询' : '该引擎没有服务端只读护栏，不开放自写 SQL'"
                  @click="sqlConn = c"
                ><Icon name="terminal" :size="13" /> SQL</button>
                <button class="btn-ghost btn-sm" :disabled="!c.client_ready || !canManage || busy"
          :title="!canManage ? '无 db.manage 权限' : (c.client_ready ? '' : '该引擎缺少客户端工具，无法备份')" @click="backup(c)">备份</button>
                <button
                  class="btn-ghost btn-sm"
                  :disabled="!c.client_ready || !canManage || busy"
                  :title="isLocalEngine(c.engine) ? '从备份文件恢复（覆盖当前库）' : '该引擎恢复需外部客户端，本环境不可用'"
                  @click="openRestore(c)"
                >恢复</button>
                <button v-if="canManage" class="btn-ghost btn-sm" :disabled="busy" @click="openEdit(c)"><Icon name="edit" :size="13" /> 编辑</button>
                <button v-if="canManage" class="btn-ghost btn-sm danger" :disabled="busy" @click="delTarget = c"><Icon name="trash" :size="13" /> 删除</button>
              </td>
            </tr>
            <tr v-if="!connRows.length"><td colspan="7">
              <EmptyState :title="`没有匹配「${q.trim()}」的连接`"
                hint="换个关键词，或清空搜索查看全部连接。">
                <template #cta>
                  <button class="btn-ghost" type="button" @click="q = ''">清空搜索</button>
                </template>
              </EmptyState>
            </td></tr>
          </tbody>
        </table>
        </div>
        <TablePager :total="connTotal" :page="connPage" :size="connSize" :page-count="connPageCount"
          @update:page="gotoConnPage" @update:size="changeConnSize" />
      </div>
      <EmptyState v-else title="暂无连接"
        hint="用上方的「新增连接」卡片登记第一个数据库；SQLite 为内建引擎，无需额外安装。">
        <template #cta>
          <button class="btn-primary" type="button" :disabled="!canManage"
            @click="focusCreateCard('db-create-card')">
            <Icon name="plus" :size="13" /> 去新增连接
          </button>
        </template>
      </EmptyState>
      </div><!-- /连接管理签 -->

      <div class="tab-pane" v-show="tab === 'data'">
      <!-- 只读浏览面板 -->
      <section class="card" v-if="browse">
        <div class="sec-head">
          <Icon name="database" :size="16" /> 浏览：{{ browse.conn.name }}
          <span class="badge">{{ engineLabel(browse.conn.engine) }}</span>
          <span class="spacer" />
          <button class="btn-ghost btn-sm" @click="closeBrowse">关闭</button>
        </div>

        <!-- 面包屑：只出真实存在的层（没有 schema 层就不补一段空路径）。
             每段可点回退到该层，末段是当前位置。 -->
        <nav v-if="bCrumbs.length" class="crumbs" aria-label="浏览路径">
          <template v-for="(c, i) in bCrumbs" :key="c.text">
            <span v-if="i" class="sep">/</span>
            <button
              v-if="!c.current && i === 0"
              type="button" class="crumb is-link" @click="pickDb(c.text)"
            >{{ c.text }}</button>
            <span v-else-if="!c.current" class="crumb is-link" @click="pickSchema(c.text)">{{ c.text }}</span>
            <span v-else class="crumb active" aria-current="page">{{ c.text }}</span>
          </template>
        </nav>

        <!-- 三层路径合并成**一行**（窄屏自动换行）。
             ⚠ 曾经把三层各写成一个 .path-row 直接挂在 .card 下：每个 .path-row 自己
             确实是 flex 横排，但它们彼此是三个**块级兄弟**，于是仍然各占一行、
             竖向堆成 44px × 3。横排必须在同一个容器里才成立。 -->
        <div class="path-bar">
          <!-- ① 库这一层：所有库平铺成下拉。
               用专属 .path-row 而不是公共 .row——公共 `.row > label` 是**表单**口径
               （label 在上、控件占满一行），三层路径堆起来会占三行；
               这里是导航，标签与控件同行更紧凑。 -->
          <div class="path-row" v-if="browse.dbs.length">
            <label>库
              <select
                :value="browse.db"
                @change="pickDb(($event.target as HTMLSelectElement).value)"
              >
                <option value="">选择库…</option>
                <option v-for="d in browse.dbs" :key="d" :value="d">{{ d }}</option>
              </select>
            </label>
          </div>

          <!-- ② schema 这一层：只有后端真的返回了下一级才渲染。
               不可预览的 schema 明确标注原因，而不是让人点进去看一句"无表"。 -->
          <div class="path-row" v-if="browse.db && hasSchemaLayer(browse.schemas)">
            <label>schema
              <select
                :value="browse.schema"
                @change="pickSchema(($event.target as HTMLSelectElement).value)"
              >
                <!-- 不要放「public（默认）」的空选项：清单里本来就有真实的 public，
                     两个都叫 public 会让人以为选哪个不一样（而且留空与选 public
                     在实现上是同一条路径）。空值 = 还没选，由提示语说明"本版只读 public"。 -->
                <option value="">选择 schema…</option>
                <option v-for="s in browse.schemas" :key="s.name" :value="s.name">
                  {{ s.name }}{{ s.previewable === false ? '（本版不可预览）' : '' }}
                </option>
              </select>
            </label>
          </div>

          <!-- ③ 表 / 视图这一层 -->
          <div class="path-row" v-if="browse.db && (bLevel === 'tables' || bLevel === 'objects')">
            <label>表
              <select
                :value="browse.table"
                :disabled="!browse.tables.length"
                @change="pickTable(($event.target as HTMLSelectElement).value)"
              >
                <option value="">{{ browse.tables.length ? '选择表…' : '（无可选对象）' }}</option>
                <option v-for="t in browse.tables" :key="t.name" :value="t.name">
                  {{ tableOptionLabel(t) }}
                </option>
              </select>
            </label>
          </div>
        </div>

        <!-- 层级提示：文案由 dbHint 按「当前层 + 实际事实」生成，不再是
             一个 tables.length === 0 就把所有情况都说成「该库无表」。
             外观直接复用公共 .hint-note（含已验证的 flex item 修法与 is-warn 配色），
             不在本视图另造一套——两套必然会漂移。`data-hint` 是稳定标识，供测试定位。 -->
        <p v-if="bHint" class="hint-note" :class="{ 'is-warn': bHint.tone === 'warn' }" :data-hint="bHint.key">
          <Icon :name="bHint.tone === 'warn' ? 'alert' : 'info'" :size="14" class="ic" />
          <span>{{ bHint.text }}</span>
        </p>

        <div class="card flush toolbar-card" v-if="browse.data">
          <!-- 导出归属这张卡（数据区），按 page-head 纪律落 .card-toolbar；
               横滚交内层 .t-scroll，否则窄屏横滚会把工具条一起带走。 -->
          <div class="card-toolbar">
            <span class="spacer" />
            <button class="btn-ghost btn-sm" type="button" :disabled="exporting"
              title="导出全表为 CSV（UTF-8 BOM + CRLF，Excel/WPS 可直接打开）；超过 20000 行会提示收窄条件"
              @click="exportCsv">{{ exporting ? '导出中…' : '导出 CSV' }}</button>
          </div>
          <div class="t-scroll">
            <table v-table-nav>
              <thead><tr><th v-for="col in browse.data.columns" :key="col">{{ col }}</th></tr></thead>
              <tbody>
                <tr v-for="(r, i) in browse.data.rows" :key="i">
                  <td v-for="(v, j) in r" :key="j" class="mono">{{ v ?? 'NULL' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <TablePager v-if="browse.data"
            :total="browse.data.total" :page="browse.data.page" :size="browseSize"
            :page-count="browsePageCount" :allow-all="false"
            @update:page="p => browse && browse.table && pickTable(browse.table, p)"
            @update:size="changeBrowseSize" />
        </div>
        <!-- 选了表但没取到行：单独说，不占用"这一层没有对象"那句话 -->
        <p v-else-if="browse.table" class="dim">正在读取「{{ browse.table }}」的数据…</p>
      </section>
      <EmptyState v-else title="尚未打开数据浏览"
        :hint="conns.length
          ? '选一个已登记的连接，直接查看它的库、表与数据。'
          : '在「连接管理」里新增连接，再回来打开数据浏览。'">
        <!-- EmptyState 只渲染具名插槽 cta：内容必须显式 <template #cta>，
             直接当默认插槽写会整块消失（vue-tsc/build 全绿，真机什么都没有）。 -->
        <template #cta>
          <template v-if="conns.length">
            <!-- 只列已登记的连接；client_ready=false 的禁用，避免点开必失败的假按钮 -->
            <select v-model="browsePickId" class="browse-pick" aria-label="选择要浏览的连接">
              <option value="" disabled>选择连接…</option>
              <option v-for="c in conns" :key="c.id" :value="String(c.id)" :disabled="!c.client_ready">
                {{ c.name }} · {{ engineLabel(c.engine) }}{{ c.client_ready ? '' : '（缺客户端）' }}
                · {{ c.default_db ?? '—' }}
              </option>
            </select>
            <button class="btn-primary btn-sm" type="button" :disabled="!canBrowsePick || busy"
              @click="startBrowseFromPicker">打开浏览</button>
          </template>
          <button v-else class="btn-primary btn-sm" type="button" @click="setTab('conns')">去新增连接</button>
        </template>
      </EmptyState>
      </div><!-- /数据浏览签 -->
    </template>

    <SqlConsole v-if="sqlConn" :conn="sqlConn" @close="sqlConn = null" />

    <!-- 恢复弹窗（高危）：确认词与备份恢复同源（「覆盖恢复」） -->
    <Teleport to="body">
    <div v-if="restoreTarget" class="mask" @click.self="closeRestore">
      <div ref="restoreBox" class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">恢复「{{ restoreTarget.name }}」</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeRestore">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <!-- 覆盖库的后果预警：公共 .hint-note.is-warn（此前 .restore-warn 硬编码 #FF5A36） -->
        <p class="hint-note is-warn">
          <Icon name="alert" :size="14" class="ic" />
          <span>将用指定备份文件<b>覆盖当前库</b>，恢复过程中库不可用。仅支持
            SQLite 立即恢复；文件必须位于文件管理允许根内。</span>
        </p>
        <p v-if="restoreError" class="err-bar form-msg" role="alert">
          <Icon name="alert" :size="15" class="ic" /><span>{{ restoreError }}</span>
        </p>
        <label class="blk">备份文件路径
          <input v-model="restoreForm.file" placeholder="/backups/myapp-2026.sql" />
        </label>
        <label class="blk">输入「覆盖恢复」以确认
          <input v-model="restoreForm.confirm" autocomplete="off" placeholder="覆盖恢复" />
        </label>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" :disabled="busy" @click="closeRestore">取消</button>
            <!-- 危险主操作 → 实心 .btn-danger（此前 btn-primary + 硬编码 background:#C73E1F） -->
            <button
              class="btn-danger"
              :disabled="busy || !restoreForm.file.trim() || restoreForm.confirm.trim() !== '覆盖恢复'"
              @click="doRestore"
            >{{ busy ? '恢复中…' : '开始恢复' }}</button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 编辑连接弹窗：username/password 不回显 → 留空=不修改 -->
    <Teleport to="body">
    <div v-if="editTarget" class="mask" @click.self="closeEdit">
      <div ref="editBox" class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">编辑连接「{{ editTarget.name }}」</h3>
          <HintTip wide label="编辑连接说明">
            <p>用户名 / 口令留空表示不修改（为安全起见不回显当前值）。</p>
          </HintTip>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeEdit">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <p v-if="editError" class="err-bar form-msg" role="alert">
          <Icon name="alert" :size="15" class="ic" /><span>{{ editError }}</span>
        </p>
        <div class="row">
          <label>名称<input v-model="editForm.name" :disabled="editSaving" /></label>
          <label>引擎
            <select v-model="editForm.engine" :disabled="editSaving">
              <option v-for="e in engines" :key="e.key" :value="e.key">{{ e.label }}</option>
            </select>
          </label>
          <label>主机<input v-model="editForm.host" :disabled="isLocalEngine(editForm.engine) || editSaving" /></label>
          <template v-if="!isLocalEngine(editForm.engine)">
            <label>端口<input v-model="editForm.port" inputmode="numeric"
              :placeholder="engineOpt(editForm.engine)?.default_port?.toString()" :disabled="editSaving" /></label>
            <label>用户名<input v-model="editForm.user" autocomplete="off" placeholder="留空=不修改" :disabled="editSaving" /></label>
            <label>口令<input v-model="editForm.password" type="password" autocomplete="new-password"
              :placeholder="editTarget.has_password ? '已设口令，留空=不修改' : '未设口令'" :disabled="editSaving" /></label>
          </template>
          <label>{{ isLocalEngine(editForm.engine) ? '数据库文件' : '库名' }}
            <input v-model="editForm.default_db" :disabled="editSaving" />
          </label>
        </div>
        <!-- 自检失败原因就地展示：按钮 title 要悬停才看得到，模态里更该直接可读 -->
        <p v-if="editTest?.status === 'fail'" class="err-bar form-msg" role="alert">
          <Icon name="alert" :size="15" class="ic" /><span>连通性自检失败：{{ editTest.msg }}</span>
        </p>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost btn-test" :disabled="editSaving || editTest?.status === 'testing'"
              :title="testTitle(editTest, '按当前表单里的值连一次（口令留空则用已存口令）')"
              @click="testEditForm">{{ testLabel(editTest) }}</button>
            <button class="btn-ghost" @click="closeEdit" :disabled="editSaving">取消</button>
            <button class="btn-primary" :disabled="editSaving || !editForm.name.trim()" @click="saveEdit">
              {{ editSaving ? '保存中…' : '保存' }}
            </button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 删除连接确认（仅删面板登记，不动真实库/文件） -->
    <ConfirmDialog v-if="delTarget" :open="!!delTarget" danger title="删除数据库连接"
      :detail="`将删除连接「${delTarget.name}」的面板登记。不会删除真实的数据库或文件，已创建的备份不受影响。`"
      @confirm="doDel" @cancel="delTarget = null" />
  </div>
</template>

<style scoped>
.crumbs { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 4px 0 12px; }
/* 面包屑段：第一段是 <button>（回退到库层），第二段是 <span>（回退到 schema 层），
   末段是 <span>（当前位置）。三者必须**看起来一致**，否则「同一排里有的能点有的不能点」
   会让人误判。统一 padding / 字号 / 行高，并把 button 的原生外观清掉。 */
.crumb {
  padding: 2px 8px; border-radius: var(--radius-chip); font-size: inherit; font-family: inherit;
  line-height: 1.5; background: none; border: 0; color: var(--c-text-dim);
}
.crumb.is-link { cursor: pointer; }
.crumb.is-link:hover { color: var(--c-text); background: var(--c-hover); }
.crumb.active { background: var(--c-primary-soft); color: var(--c-primary); }
.sep { color: var(--c-text-dim); }
/* 浏览路径的三层选择：整个 path-bar 是一行弹性容器（窄屏换行）。
   每一段里标签与控件**同行**（导航语义，不是表单）。
   公共 `.row > label` 是竖排表单口径，三层叠起来白占三行高度。 */
/* 空态的连接选择器在 EmptyState 的 flex .cta 里：必须先压掉全局 select{width:100%}，
   否则它会吃满整行并把「打开浏览」挤出去（flex 条控宽纪律）。 */
.browse-pick { width: auto; flex: 0 1 320px; max-width: 320px; }
.path-bar { display: flex; gap: 14px; flex-wrap: wrap; align-items: center; margin: 0 0 10px; }
.path-row { display: flex; align-items: center; }
.path-row > label {
  display: flex; align-items: center; gap: 6px; white-space: nowrap;
  font-size: var(--fs-12); color: var(--c-text-dim);
}
.path-row > label select { min-width: 150px; max-width: 300px; }
/* 「表」是最长、最常看的一层，给它更宽的余量 */
.path-row:last-child > label select { min-width: 220px; max-width: 380px; }
/* 遮罩 / 弹窗框 / 标题行 / 关闭按钮 / 字段 / 操作条 / 后果预警一律取 main.css 的公共式样。
   此前这里私有复刻了 .restore-warn（硬编码 #FF5A36）、.modal-actions、.danger-btn（#C73E1F）。 */
/* 连接表列宽（站点表范式）：库/文件为唯一弹性列；操作列 480px 容下
   测试 / 浏览 / SQL / 备份 / 恢复 / 编辑 / 删除 7 个带文字按钮。
   ⚠ 加宽操作列必须同步收紧其它固定列：表格是 fixed 布局，总宽不足时
   被压的是唯一的弹性列（实测只加操作列 → 库列剩 39px，只剩「/…」）。 */
/* 列宽改 px（原为百分比）：引擎/主机是纯文本、客户端是徽章，按实测内容宽定；
   ⚠ 操作列必须与下面 .acts 的 min-width:480 一致——写成 300 时列被压到 300，
   而 td 仍强制 480，7 个按钮溢出单元格 161px（最后一列跑到视口外）。 */
col.w-dbname { width: 82px; }
col.w-dbremark { width: 120px; }  /* 备注（022）：ellipsis + title 兜长文 */
col.w-dbeng { width: 104px; }     /* PostgreSQL / SQL Server 实测 74px + 内边距 26 */
col.w-dbhost { width: 152px; }    /* 192.168.1.78:19843 实测 121px */
col.w-dbdb { width: auto; }       /* 唯一弹性列 */
col.w-dbcli { width: 110px; }     /* 「客户端就绪」徽章 67px + 内边距 26 = 93，留余量给 badge 内边距 */
col.w-dbacts { width: 480px; }    /* 7 个带文字按钮实测 474px */
/* 操作列下限（审计 U-窄屏）：auto 布局下 col 的 width 只是建议，min-width 须落
   在 td 上；7 个按钮实测需 474px（含内边距），给 480 留余量。
   注意 .nowrap 已在单元格 class 上提供不换行，这里只补下限宽度。 */
.acts { white-space: nowrap; min-width: 480px; }
/* 连接表的最小总宽。fixed 布局下总宽不足时被牺牲的永远是唯一的弹性列——
   1280 档实测「库 / 文件」被压到 22px（只剩「/…」，看不出是哪个库），
   而 td 的 min-width 在 table-layout:fixed 里不参与列宽计算（实测无效）。
   给整表下限，超宽部分交给 .t-scroll 横滚：看得见比挤成一条线强。 */
table.db-conns { min-width: 1128px; }
/* 自检按钮的文案会随结果变化（测试 / 测试中… / 正常 82ms / 连接失败）。
   固定最小宽度 = 三种状态都不改变列宽，避免表格随点击抖动。 */
.btn-test { min-width: 84px; justify-content: center; }
/* 备注单元格：内联编辑组件自带内边距，单元格再收紧一点保持行高紧凑 */
td.remark-cell { padding: var(--row-py) 10px; }
</style>
