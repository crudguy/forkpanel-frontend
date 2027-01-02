<script setup lang="ts">
/**
 * 面板托管的应用（systemd 单元 + 自动反代站点）。
 *
 * 与「网站」页的关系是**投影**：每个启用态应用会自动持有一个同名反向代理站点
 * （上游 = `http://127.0.0.1:<port>`），站点本身仍可在「网站」页改域名/WAF。
 * 应用页只管**进程怎么起**。
 *
 * 能力门控（请求前判定，`auth.can` 与 `auth.supported` 分属两套命名空间）：
 * - 菜单可见：`service.view`（本质就是 systemd 单元托管，后端复用该权限点）
 * - 页内动作：`service.manage`
 * - 建反代站点还需 `webserver.manage` 能力位 + `site.manage` 权限（后端叠加校验）
 */
import { ref, onMounted, computed, watch } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { CAP, type AppInfo, type AppRuntimeInfo } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import Icon from '@/components/Icon.vue'
import HelpBtn from '@/components/HelpBtn.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import SortTh from '@/components/SortTh.vue'
import TablePager from '@/components/TablePager.vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppLogsDialog from '@/components/AppLogsDialog.vue'
import { toast, toastError } from '@/composables/useToast'
import { useAsync } from '@/composables/useAsync'
import { useTableControls, type SortColumn } from '@/composables/useTableControls'
import { matchFields } from '@/composables/listSearch'
import HelpDrawer from '@/components/HelpDrawer.vue'

const auth = useAuthStore()

// 新建 / 编辑弹窗：表单与保存全部由 AppFormDialog 自持。父级只管「打开哪一个」，
// 并在打开前刷新运行时目录 / 系统用户（弹窗不自持这两类请求，与拆分前调用次数一致）。
const modalOpen = ref(false)
const editing = ref<AppInfo | null>(null)
function openCreate() {
  editing.value = null
  modalOpen.value = true
  void loadCatalog()
  void loadSystemUsers()
}
function openEdit(a: AppInfo) {
  editing.value = a
  modalOpen.value = true
  void loadCatalog()
  void loadSystemUsers()
}

const apps = ref<AppInfo[]>([])
const runtimes = ref<AppRuntimeInfo[]>([])
/** 已安装的系统包集合——只用于在弹窗里显示「系统包 xxx 未装」，**不做「你没有 X」的断言** */
const installedPkgs = ref<Set<string>>(new Set())
/** 包状态是否可探测（能力位 + 权限点双门控；失败静默降级为不显示） */
const pkgDetectable = ref(false)

const { loading, error, run } = useAsync(true)
const onError = (e: unknown) => { error.value = errorText(e) }
/** 帮助抽屉（A6）：列表卡顶栏右侧的「?」打开，承载「应用 = systemd + 反代站点」的完整说明。
 *  按钮与「新建应用」并列在卡片顶栏最右（参考网站页）；零应用时列表卡不渲染、? 一并隐藏，
 *  但 EmptyState 已给上手引导，更深的说明在抽屉里。 */
const helpOpen = ref(false)

// 全站表格约定：分页 + 排序走 useTableControls，页脚用 <TablePager>。
// 应用表按字段排序：名称/运行时/状态/单元是文本列 → localeCompare 升序；
// 端口是标识型数值（不是"越大越重要"的指标）→ 升序；域名是多值列，拼成串再比；
// 托管是布尔 → 未托管在前。默认按应用名升序。
const appSortCols: SortColumn<AppInfo>[] = [
  { key: 'name', dir: 'asc', compare: (a, b) => (a.name ?? '').localeCompare(b.name ?? '') },
  { key: 'runtime_label', dir: 'asc', compare: (a, b) => (a.runtime_label ?? '').localeCompare(b.runtime_label ?? '') },
  { key: 'port', dir: 'asc', compare: (a, b) => (a.port ?? 0) - (b.port ?? 0) },
  { key: 'domains', dir: 'asc', compare: (a, b) => (a.domains || []).join(', ').localeCompare((b.domains || []).join(', ')) },
  { key: 'state', dir: 'asc', compare: (a, b) => (a.state ?? '').localeCompare(b.state ?? '') },
  { key: 'unit', dir: 'asc', compare: (a, b) => (a.unit ?? '').localeCompare(b.unit ?? '') },
  { key: 'enabled', dir: 'asc', compare: (a, b) => Number(a.enabled) - Number(b.enabled) },
]
/**
 * 列表本地检索：应用名 / 运行时 / 端口 / 域名 / 单元都是用户定位应用时实际看的值，
 * 全部纳入匹配。纯前端过滤，不发请求——应用是本机托管的有限集合，即时反馈更划算。
 */
const q = ref('')
const statusFilter = ref<'all' | 'enabled' | 'disabled' | 'running' | 'stopped' | 'failed'>('all')
const filteredApps = computed(() => apps.value.filter(a => {
  if (statusFilter.value === 'enabled' && !a.enabled) return false
  if (statusFilter.value === 'disabled' && a.enabled) return false
  if (statusFilter.value === 'running' && a.state !== 'running') return false
  if (statusFilter.value === 'stopped' && a.state !== 'stopped') return false
  if (statusFilter.value === 'failed' && a.state !== 'failed') return false
  return matchFields(q.value, [a.name, a.runtime_label, String(a.port ?? ''), ...(a.domains ?? []), a.unit, a.state])
}))
const { size, page, pageCount, pageRows, total, sortDir, toggleSort, changeSize, gotoPage, isSorted } =
  useTableControls<AppInfo>({
    rows: filteredApps, defaultSize: 100, defaultSort: { key: 'name', dir: 'asc' }, columns: appSortCols,
    persistKey: 'apps.list',
  })
/** 改搜索词回第一页：否则「搜到 2 条却停在第 5 页」会先空一屏再被夹回来 */
watch(q, () => { page.value = 1 })

// 系统用户列表（运行用户下拉的真实数据源）：打开应用表单时拉取，失败则退回手填。
const systemUsers = ref<{ name: string; uid: number; login_allowed: boolean }[]>([])
async function loadSystemUsers() {
  try {
    systemUsers.value =
      (await api.get<{ name: string; uid: number; login_allowed: boolean }[]>(API.system.users())) ?? []
  } catch {
    // 拉取失败（权限不足 / 后端未接入）不阻断表单：用户仍可手填任意已存在账号
  }
}
type AppAction = 'start' | 'stop' | 'restart'
type AppOp = AppAction | 'enable' | 'remove'
/** 在途操作（按行记录、可并存）：启动/重启在途时允许同一行再下发停止以中断。
 *  单值 busyId 会被并存的第二个操作覆盖，先完成的那次还会把后一次的在途状态清掉。 */
const pending = ref<{ id: number; op: AppOp }[]>([])
function rowBusy(id: number) { return pending.value.some((p) => p.id === id) }
function hasOp(id: number, op: AppOp) { return pending.value.some((p) => p.id === id && p.op === op) }
function beginOp(id: number, op: AppOp) { pending.value = [...pending.value, { id, op }] }
function endOp(id: number, op: AppOp) {
  const i = pending.value.findIndex((p) => p.id === id && p.op === op)
  if (i >= 0) pending.value = pending.value.filter((_, j) => j !== i)
}
const anyBusy = computed(() => pending.value.length > 0)
const canManage = computed(() => auth.can('service.manage'))
const webSupported = computed(() => auth.supported(CAP.WEBSERVER_MANAGE))
/** 日志入口的门控与后端 journal 端点一致：service.view 权限 + service.manage 能力位 */
const canViewLog = computed(() => auth.enabled(CAP.SERVICE_MANAGE, 'service.view'))

/** 日志弹窗：存当前应用，弹窗自持 journal 读取与 SSE 跟随 */
const logsOpen = ref(false)
const logsApp = ref<AppInfo | null>(null)
function openLogs(a: AppInfo) {
  logsApp.value = a
  logsOpen.value = true
}
function logTitle(a: AppInfo) {
  if (!canViewLog.value) return '无 service.view 权限'
  if (!a.enabled) return '先启用托管（单元已删除）才能查看日志'
  return '查看应用日志（systemd journal）'
}

async function load(silent = false) {
  await run(
    async () => { apps.value = (await api.get<AppInfo[]>(API.apps.list())) ?? [] },
    onError,
    { silent },
  )
}

/**
 * 运行时目录来自**后端**（`/api/v1/apps/catalog`），前端不硬编码语言表。
 * 顺带在此拉一次包状态，用于「系统包未装」提示。
 */
async function loadCatalog() {
  try {
    const r = await api.get<{ runtimes: AppRuntimeInfo[] }>(API.apps.catalog())
    runtimes.value = r?.runtimes ?? []
  } catch {
    // 已有目录时保留上次成功的结果：一次刷新失败不该把运行时下拉和默认命令一起清空。
    if (!runtimes.value.length) runtimes.value = []
  }
  // 包状态是锦上添花：探测失败就静默不显示，不该拖累主流程
  pkgDetectable.value = auth.enabled(CAP.PACKAGE_INSTALL, 'package.manage')
  if (!pkgDetectable.value) return
  try {
    const p = await api.get<{ packages: { name: string }[] }>(API.packages.list())
    installedPkgs.value = new Set((p?.packages ?? []).map(x => x.name))
  } catch { pkgDetectable.value = false }
}

async function act(a: AppInfo, action: AppAction) {
  beginOp(a.id, action)
  try {
    await api.post(API.apps.act(a.id), { act: action })
    await load(true)
    toast(`已${action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启'} ${a.name}`)
  } catch (e) {
    toastError(e)
  } finally {
    endOp(a.id, action)
  }
}

async function toggleEnabled(a: AppInfo, val: boolean, el?: HTMLInputElement) {
  beginOp(a.id, 'enable')
  try {
    await api.patch(API.apps.patch(a.id), { enabled: val })
    await load(true)
    toast(val ? `已托管 ${a.name}（单元已装、反代站点已下发）` : `已停止托管 ${a.name}（撤下站点并删除单元）`)
  } catch (e) {
    toastError(e)
    await load(true) // 失败时回滚开关的真实状态，不靠前端猜
    // 用户点 checkbox 已把 DOM checked 翻成 val；load(true) 重设 apps.value 后
    // :checked="a.enabled" 的绑定值 true→true 未变，Vue patch 会跳过写回 DOM，
    // 于是开关滞留在乐观值上撒谎。这里显式把 DOM 同步回后端真实状态。
    const cur = apps.value.find((x) => x.id === a.id)
    if (cur && el) el.checked = cur.enabled
  } finally {
    endOp(a.id, 'enable')
  }
}

/** 待删除应用：存 ref 驱动 ConfirmDialog，避免原生 confirm 阻塞且样式与 .modal 体系割裂。 */
const pendingRemove = ref<AppInfo | null>(null)
function askRemove(a: AppInfo) { pendingRemove.value = a }
async function doRemove() {
  const a = pendingRemove.value
  pendingRemove.value = null
  if (!a) return
  beginOp(a.id, 'remove')
  try {
    await api.del(API.apps.remove(a.id))
    await load()
    toast(`已删除应用 ${a.name}`)
  } catch (e) {
    toastError(e)
  } finally {
    endOp(a.id, 'remove')
  }
}

/** systemd 状态 → 徽章类。null（探测失败）单独一档，别混成 unknown。
 *  配色走全站统一的 badge-* 彩色药丸（main.css），与 Sites/WAF 一致——
 *  此前这里用 .ok/.warn/.err 文字色工具类配 .badge，得到的是「灰底彩字」而非药丸。 */
/**
 * systemd 状态（后端下发 `ServiceState` 的小写形式）→ 徽章。
 * ⚠ 这里不是 Docker 的 `running`：应用页的 state 来自 `systemctl`，
 * 运行中是 `active`，历史上误写成 `running` 会让运行中应用显示「已停止」。
 */
function stateBadge(s: string | null): { cls: string; text: string } {
  if (s === null) return { cls: '', text: '—' }
  if (s === 'active') return { cls: 'badge-ok', text: '运行中' }
  if (s === 'failed') return { cls: 'badge-danger', text: '失败' }
  if (s === 'activating' || s === 'deactivating' || s === 'reloading') return { cls: 'badge-info', text: s }
  if (s === 'unknown') return { cls: 'dim', text: '状态未知' }
  return { cls: 'dim', text: '已停止' }
}

const TRANSITION_STATES = new Set(['activating', 'deactivating', 'reloading'])
const STOPPED_STATES = new Set(['inactive', 'failed'])
const ACTION_LABEL: Record<AppAction, string> = { start: '启动', stop: '停止', restart: '重启' }

/**
 * 动作按钮的真实状态控制：托管开关只是「单元在不在」，运行态才是「能不能这么点」。
 * - 启动 / 重启在途：停止可用（长启动可手动中断），其余动作锁住；
 * - 停止在途：三者全锁，避免重复下发停止；
 * - 已停止 / 失败：锁停止与重启（重启在 UI 语义上要求当前在跑），保留启动作为恢复入口；
 * - activating（启动中）：停止可用（可中断），启动/重启锁住；deactivating/reloading 全锁；
 * - 探测失败（null / unknown）：不猜状态，不锁死用户，仍允许操作并交由后端给出真实错误。
 */
function actionDisabled(a: AppInfo, action: AppAction): boolean {
  if (!canManage.value || !a.enabled) return true
  if (hasOp(a.id, action)) return true
  const ops = pending.value.filter((p) => p.id === a.id).map((p) => p.op)
  const interruptible = ops.includes('start') || ops.includes('restart')
  if (action === 'stop') {
    if (interruptible) return false
    if (ops.length) return true
  } else if (ops.length) {
    return true
  }
  const s = a.state
  if (s && TRANSITION_STATES.has(s)) {
    return action === 'stop' ? s !== 'activating' : true
  }
  // 运行中：只有「启动」无意义要锁；停止 / 重启是用户要用的操作。
  if (s === 'active') return action === 'start'
  if (s && STOPPED_STATES.has(s)) return action === 'start' ? false : true
  return false
}

function actionTitle(a: AppInfo, action: AppAction): string {
  if (!canManage.value) return '无 service.manage 权限'
  if (!a.enabled) return '先启用托管才能' + ACTION_LABEL[action]
  if (hasOp(a.id, action)) return `正在${ACTION_LABEL[action]}，请稍候`
  if (action === 'stop' && (hasOp(a.id, 'start') || hasOp(a.id, 'restart')))
    return '停止应用（中断当前启动/重启）'
  if (rowBusy(a.id)) return '正在执行，请稍候'
  if (a.state === 'activating' && action === 'stop') return '停止应用（中断启动）'
  if (!actionDisabled(a, action)) return ACTION_LABEL[action]
  const s = a.state
  if (s && TRANSITION_STATES.has(s)) return `状态为 ${s}，切换完成后再操作`
  if (s === 'active') return action === 'start' ? '应用已在运行' : ACTION_LABEL[action]
  if (s && STOPPED_STATES.has(s)) {
    return action === 'start' ? `启动应用（当前 ${s}）` : `应用未运行（${s}），无需${ACTION_LABEL[action]}`
  }
  return '状态探测失败，仍可尝试操作'
}

onMounted(() => { void load(); void loadCatalog(); void loadSystemUsers() })
</script>

<template>
  <div class="view list-fill">
    <p v-if="error" class="err-bar" role="alert">
      <Icon name="alert" :size="15" class="ic" /><span>{{ error }}</span>
      <button class="btn-ghost btn-sm err-retry" type="button" @click="load()">重试</button>
    </p>

    <!-- 与网站/WAF/证书页同构：骨架 → 数据卡（工具栏 + 表格）→ 空态自带 #cta。
         工具栏随数据卡渲染；空态下「新建应用」入口由 EmptyState 的 #cta 提供 -->
    <div v-if="loading && !apps.length" class="skeleton box" />
    <div v-else-if="apps.length" class="card flush toolbar-card list-card">
      <div class="card-toolbar">
        <span class="count">
          <template v-if="q.trim() || statusFilter !== 'all'">找到 {{ filteredApps.length }} / 共 {{ apps.length }} 个应用</template>
          <template v-else>共 {{ apps.length }} 个应用</template>
        </span>
        <span class="spacer" />
        <input v-model="q" class="filter" type="search" autocomplete="off" placeholder="搜索名称 / 域名 / 运行时…"
          aria-label="搜索应用" />
        <button v-if="q" class="btn-ghost btn-sm" type="button" title="清空搜索" @click="q = ''">清空</button>
        <select v-model="statusFilter" class="filter filter-sel" aria-label="按状态筛选应用">
          <option value="all">全部状态</option>
          <option value="running">运行中</option>
          <option value="stopped">已停止</option>
          <option value="failed">失败</option>
          <option value="enabled">已托管</option>
          <option value="disabled">未托管</option>
        </select>
        <HelpBtn title="应用说明" aria-label="应用说明" :expanded="helpOpen" @click="helpOpen = true" />
        <RefreshBtn :disabled="loading || anyBusy" @click="load()" />
        <button class="btn-primary" :disabled="(!canManage || !webSupported) || anyBusy"
          :title="canManage ? (webSupported ? '' : '需要 webserver 能力才能建反代站点') : '无 service.manage 权限'"
          @click="openCreate">
          <Icon name="plus" :size="14" /> 新建应用
        </button>
      </div>
      <div class="t-scroll">
      <table class="fixed" v-table-nav>
        <!-- 应用表列宽独立一套（不与站点/证书表共用 class，避免改一处漂一片） -->
        <colgroup>
          <col class="app-name" /><col class="app-rt" /><col class="app-port" /><col class="app-dom" />
          <col class="app-state" /><col class="app-unit" /><col class="app-en" /><col class="app-acts" />
        </colgroup>
        <thead>
          <tr>
            <SortTh label="应用" :active="isSorted('name')" :dir="sortDir" @sort="toggleSort('name')" />
            <SortTh label="运行时" :active="isSorted('runtime_label')" :dir="sortDir" @sort="toggleSort('runtime_label')" />
            <SortTh label="端口" :active="isSorted('port')" :dir="sortDir" @sort="toggleSort('port')" />
            <SortTh label="域名" :active="isSorted('domains')" :dir="sortDir" @sort="toggleSort('domains')" />
            <SortTh label="状态" :active="isSorted('state')" :dir="sortDir" @sort="toggleSort('state')" />
            <SortTh label="单元" :active="isSorted('unit')" :dir="sortDir" @sort="toggleSort('unit')" />
            <SortTh label="托管" :active="isSorted('enabled')" :dir="sortDir" @sort="toggleSort('enabled')" />
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="a in pageRows" :key="a.id">
            <td class="ellipsis-col" :title="a.name">{{ a.name }}</td>
            <td class="dim">{{ a.runtime_label }}</td>
            <td class="mono">{{ a.port }}</td>
            <td class="ellipsis-col" :title="a.domains.join(', ')">
              {{ a.domains.length ? a.domains.join(', ') : '—' }}
            </td>
            <td>
              <span class="badge" :class="stateBadge(a.state).cls">{{ stateBadge(a.state).text }}</span>
            </td>
            <td class="mono ellipsis-col dim" :title="a.unit">{{ a.unit }}</td>
            <td>
              <label class="switch" :title="a.enabled ? '点击停止托管（撤站点 + 删单元）' : '点击托管（装单元 + 建站点）'">
                <input type="checkbox" :checked="a.enabled" :disabled="!canManage || rowBusy(a.id)"
                  @change="toggleEnabled(a, ($event.target as HTMLInputElement).checked, $event.target as HTMLInputElement)" />
                <i />
              </label>
            </td>
            <td class="col-actions">
              <!-- 宽屏「图标 + 文字」，≤1400 由 main.css 的 .tool-label 统一收成纯图标。
                   文字被收起后 aria-label 是唯一可访问名称（其中带应用名，便于读屏区分行）。 -->
              <button class="btn-ghost btn-sm" :disabled="actionDisabled(a, 'start')"
                :aria-label="`${ACTION_LABEL.start} ${a.name}`" :title="actionTitle(a, 'start')" @click="act(a, 'start')"><Icon name="play" :size="13" /><span class="tool-label">{{ ACTION_LABEL.start }}</span></button>
              <button class="btn-ghost btn-sm" :disabled="actionDisabled(a, 'stop')"
                :aria-label="`${ACTION_LABEL.stop} ${a.name}`" :title="actionTitle(a, 'stop')" @click="act(a, 'stop')"><Icon name="stop" :size="13" /><span class="tool-label">{{ ACTION_LABEL.stop }}</span></button>
              <button class="btn-ghost btn-sm" :disabled="actionDisabled(a, 'restart')"
                :aria-label="`${ACTION_LABEL.restart} ${a.name}`" :title="actionTitle(a, 'restart')" @click="act(a, 'restart')"><Icon name="refresh" :size="13" /><span class="tool-label">{{ ACTION_LABEL.restart }}</span></button>
              <button class="btn-ghost btn-sm" :disabled="!canViewLog || !a.enabled"
                :aria-label="`日志 ${a.name}`" :title="logTitle(a)" @click="openLogs(a)"><Icon name="file" :size="13" /><span class="tool-label">日志</span></button>
              <button class="btn-ghost btn-sm" :disabled="!canManage || rowBusy(a.id)"
                :aria-label="`编辑 ${a.name}`" :title="canManage ? '编辑' : '无 service.manage 权限'" @click="openEdit(a)">
                <Icon name="edit" :size="13" /><span class="tool-label">编辑</span>
              </button>
              <button class="btn-ghost btn-sm" :disabled="!canManage || rowBusy(a.id)"
                :aria-label="`删除 ${a.name}`" :title="canManage ? '删除' : '无 service.manage 权限'" @click="askRemove(a)">
                <Icon name="trash" :size="13" /><span class="tool-label">删除</span>
              </button>
            </td>
          </tr>
                      <tr v-if="!pageRows.length"><td colspan="8">
            <EmptyState :title="q.trim() ? `没有匹配「${q.trim()}」的应用` : (statusFilter !== 'all' ? '没有匹配状态的应用' : '暂无应用')"
              :hint="(q.trim() || statusFilter !== 'all') ? '换个关键词或筛选条件，或清空后查看全部应用。' : undefined">
              <template #cta>
                <button v-if="q.trim() || statusFilter !== 'all'" class="btn-ghost" type="button" @click="q = ''; statusFilter = 'all'">清空筛选</button>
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
    <EmptyState v-else title="暂无托管应用"
      hint="点「新建应用」登记一个进程：选运行时、填工作目录与启动命令，面板会装好 systemd 单元并自动建好反代站点">
      <template #cta>
        <button class="btn-primary" :disabled="(!canManage || !webSupported) || anyBusy"
          :title="canManage ? (webSupported ? '' : '需要 webserver 能力才能建反代站点') : '无 service.manage 权限'"
          @click="openCreate">
          <Icon name="plus" :size="13" /> 新建应用
        </button>
      </template>
    </EmptyState>

    <!-- 新建 / 编辑弹窗：表单回填 / 校验 / 保存 / 分区导航 / 目录选择器全部自持。 -->
    <AppFormDialog v-model:open="modalOpen" :app="editing"
      :runtimes="runtimes" :installed-pkgs="installedPkgs"
      :pkg-detectable="pkgDetectable" :system-users="systemUsers"
      @saved="load" />

    <!-- 日志弹窗：读取该应用 systemd 单元的 journal，交互同服务详情「日志」页签 -->
    <AppLogsDialog :open="logsOpen" :app="logsApp" @close="logsOpen = false" />

    <ConfirmDialog :open="!!pendingRemove" danger title="删除应用"
      :detail="`将同时：撤下反向代理站点、停止并删除 systemd 单元 ${pendingRemove?.unit ?? ''}、删除面板登记。（不会删除你的项目代码与构建产物）`"
      :confirm-word="pendingRemove ? pendingRemove.name : ''"
      @confirm="doRemove" @cancel="pendingRemove = null" />

    <!-- 完整说明收进帮助抽屉（A6）：头部「?」打开。
         浮层组件放链尾：**不得**插在 v-if / v-else 链中间（会打断相邻性，模板编译直接报错）。 -->
    <HelpDrawer :open="helpOpen" title="应用说明" @close="helpOpen = false">
      <p>一个应用包含面板托管的应用进程，以及一个自动配置的访问站点。<b>代码构建和依赖安装需你自己在项目目录完成</b>，面板只负责启动进程。</p>
      <h4>与「网站」页的关系</h4>
      <p>勾选「托管」会装单元并让应用运行；<b>填写域名才自动生成同名反代站点</b>，留空则不建站、
        只能直连应用自己的端口。<b>留空不改变应用自身的监听地址</b>：它若绑 <code>0.0.0.0</code>，
        面板不会替它收回外网端口。域名、防护等站点设置仍可在「网站」页修改。</p>
      <h4>托管开关</h4>
      <p>开启即创建运行服务并建站，关闭则撤掉站点和服务。<b>不会删除你的项目代码与构建产物。</b></p>
      <h4>运行用户</h4>
      <p>留空时面板会创建专用账号，以非 root 身份运行应用。</p>
    </HelpDrawer>
  </div>
</template>

<style scoped>
/* 应用表列宽：名称唯一弹性列（吸收剩余），其余按实测控件/取值定宽——与 Sites/Certs
   同款「实测 px + 弹性列」范式。此前用百分比（14%/8%/…），按 SitesView 注释会
   在窄屏把名称列压到 29px、把弹性列挤成 0，故统一改 px。 */
.app-name { width: auto; }
.app-rt   { width: 78px; }
.app-port { width: 70px; }
.app-dom  { width: 212px; }
.app-state{ width: 88px; }
.app-unit { width: 190px; }
.app-en   { width: 70px; }
/* 6 个「图标 + 文字」按钮（启动/停止/重启/日志/编辑/删除）各约 61px + 5×6 间距
   + 单元格内边距 26 ≈ 422，取 430；≤1400 收成纯图标（.tool-label 收字）后回到
   6×29 + 5×6 + 26 = 230，取 236。 */
.app-acts { width: 430px; }
@media (max-width: 1400px) {
  .app-acts { width: 236px; }
}
/* 字段说明已统一收进 HintTip（悬停展开）：此处不再有常驻的 .hint-inline。 */
.filter-sel { width: auto; flex: 0 1 150px; min-width: 120px; }
</style>
