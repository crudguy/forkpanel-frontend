<script setup lang="ts">
/**
 * 日志查看（一次性拉取 + 实时跟随）。
 *
 * 四个刻意的设计：
 * 1. grep 是**字面量**匹配，不是正则 —— 后端刻意不做正则（ReDoS）。UI 措辞必须说清。
 * 2. 行数上限由服务端强制（2000），UI 只做提示不做承诺。
 * 3. 实时跟随走 SSE（`/api/v1/logs/stream`，服务端先补历史再推增量），
 *    断开即关连接；前端只保留最近 2000 行，避免长时间跟随把内存吃光。
 * 4. 级别 / 时间筛选与「聚合统计」**同口径**：筛选条件（level/since）会一并传给
 *    stats 端点，统计的 level 分布、直方图、高频模式都反映当前筛选结果。
 * 5. **「加载更早」用 until 游标往前翻**，不是把行数上限改大：服务端 2000 行的
 *    上限是内存保护，放宽它只会让低配机器先 OOM。向前翻一批 = 以当前最早一条
 *    （ts-1）为 until 再取 2000 行，直到该源没有更早记录（或 journald 保留期起点）。
 *    日志行时间带月日与秒：只显示 HH:MM 时，跨天的两段日志根本分不清先后。
 */
import { ref, onMounted, onUnmounted, watch, computed, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { CAP, fmtDateTime, fmtDateTimeSec, fmtLogStamp } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import HintTip from '@/components/HintTip.vue'
import Icon from '@/components/Icon.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { useEventStream } from '@/composables/useEventStream'
import { createLogRowStore } from '@/composables/logRows'
import { useLogViewport } from '@/composables/useLogViewport'
import { toast } from '@/composables/useToast'
import { copyText } from '@/composables/systemClipboard'

/**
 * 日志类别：同一组件被日志中心的多个子路由复用（系统 / 应用 / 站点）。
 * 只影响「列出哪些来源」，读取/跟随/统计/下载的实现完全共用——这样应用与站点日志
 * 不必各写一套查看器，模块自身的日志入口（应用弹窗、站点日志弹窗）也不受影响。
 */
const props = defineProps<{
  scope?: 'system' | 'apps' | 'sites'
}>()

interface Src { id: string; label: string; kind: string }
interface Line { ts: number | null; level: string | null; text: string }
/** 入站时分配的稳定 id：超过 2000 行从头 splice 后，下标会前移而 id 不会 */
interface LogLine extends Line { uid: number }
let lineSeq = 0
function withUid(l: Line): LogLine { return { ...l, uid: ++lineSeq } }

const MAX_KEEP = 2000
/** 单次读取上限（与后端 MAX_LINES 一致）：翻页也按这个批量取 */
const READ_MAX = 2000
/** 列表总量上限：向前翻页会让行数持续增长（2000 行/批）。渲染已窗口化（DOM 只留
 *  可视区附近的行），这里的上限约束的是**内存里的行模型**；2 万行是"能翻得够远"与
 *  "内存/行模型维护成本可接受"的折中。超出时从**底部**（较新）裁剪——用户正在看
 *  历史，先保证手上的这段不断档，刷新即恢复最新视图。 */
const OLDER_KEEP_MAX = 20000

/** 「加载更早」游标：正在浏览的历史窗口的 until（Unix 秒，0 = 看最新）。
 *  与 `?at=` 的历史定位互斥——at 是"尖峰前后 5 分钟"的精确窗口，不该往前翻出窗口。 */
const olderUntil = ref(0)
const loadingOlder = ref(false)
/** 该源已经没有更早记录（或到了 journald 保留期起点） */
const noMoreOlder = ref(false)

/** 级别筛选选项（值与后端归一桶名一致：error/warn/info/debug） */
const LEVELS = [
  { v: '', label: '全部级别' },
  { v: 'error', label: 'Error' },
  { v: 'warn', label: 'Warn' },
  { v: 'info', label: 'Info' },
  { v: 'debug', label: 'Debug' },
] as const

/** 时间筛选预设（相对窗口）。自文件源无时间戳，该控件会被禁用。 */
const SINCE_PRESETS = [
  { k: '', label: '全部时间', sec: 0 },
  { k: '15m', label: '最近 15 分钟', sec: 900 },
  { k: '1h', label: '最近 1 小时', sec: 3600 },
  { k: '6h', label: '最近 6 小时', sec: 21600 },
  { k: '24h', label: '最近 24 小时', sec: 86400 },
  { k: '7d', label: '最近 7 天', sec: 604800 },
] as const
const FILE_KINDS = ['site_access', 'site_error', 'file'] as const
/** 各类别包含的源 kind（取值与后端 /logs/sources 的 kind 字段一致） */
const SCOPE_KINDS: Record<'system' | 'apps' | 'sites', readonly string[]> = {
  // system 页签的来源下拉里包含「防火墙拦截日志」（kind=firewall，nft 默认拒绝丢包）
  system: ['system', 'panel', 'firewall'],
  apps: ['service'],
  sites: ['site_access', 'site_error'],
}

const auth = useAuthStore()
const sources = ref<Src[]>([])
const cur = ref('')
const lines = ref<LogLine[]>([])
const grep = ref('')
// 初值与下拉选项对齐（审计 F22）：此前 200 不在 100/500/2000 选项内，
// 首屏下拉无匹配项，显示行数与实际请求行数不符
const count = ref(100)
const error = ref('')
const capped = ref(false)
const follow = ref(false)
const viewEl = ref<HTMLElement | null>(null)

// A8 筛选状态
const level = ref('')
const since = ref('')
// A8 重复行折叠
const foldRepeats = ref(true)
const expandedGroups = ref<Set<number>>(new Set())

// ① 软换行：默认关（横向滚动），开启后长行自动折行
const wrapLines = ref(false)
// ② 复制当前视图：复制当前过滤/折叠后的可见文本
const copyDone = ref(false)
// ③ 非跟随模式自动刷新（秒；0=关）。跟随由 SSE 实时推送，二者互斥
const autoRefresh = ref(0)
let autoTimer: number | undefined

// 行模型 + 窗口化渲染（见 logRows.ts）：追加只动尾部一行，渲染只取可视区附近的
// 若干行；未渲染的行用上下占位块撑高度，DOM 行数与日志总行数脱钩。
const rowStore = createLogRowStore({
  fold: () => foldRepeats.value,
  expanded: () => expandedGroups.value,
})
const viewport = useLogViewport({
  rows: () => rowStore.rows,
  version: rowStore.version,
  wrap: () => wrapLines.value,
  pinned: () => follow.value,
  getEl: () => viewEl.value,
})
const windowRows = viewport.visible
const padTop = viewport.padTop
const padBottom = viewport.padBottom

const curSource = computed(() => sources.value.find(s => s.id === cur.value))
/** 当前 Tab 对应的来源子集：来源列表仍是一次拉取，切 Tab 只改过滤，不重复请求 */
const scopeSources = computed(() => {
  const kinds = SCOPE_KINDS[props.scope ?? 'system']
  return sources.value.filter(s => kinds.includes(s.kind))
})
const emptyMeta = computed(() => {
  switch (props.scope ?? 'system') {
    case 'apps':
      return {
        title: '暂无应用日志源',
        hint: '在「应用」页创建并启用应用后，这里会列出各自的 systemd 单元日志（panel-app-<名称>.service）。',
      }
    case 'sites':
      return {
        title: '暂无站点日志源',
        hint: '在「网站 → 编辑站点」开启独立日志后，这里会列出站点的访问 / 错误日志文件。',
      }
    default:
      return {
        title: '无可用日志源',
        hint: '本机没有 journald，也未检测到可读的日志文件。',
      }
  }
})
const isFileSource = computed(() => FILE_KINDS.includes((curSource.value?.kind ?? '') as typeof FILE_KINDS[number]))
/** 时间筛选只在 journald 源有意义；文件源行没有时间戳 → 禁用并诚实说明 */
const sinceUnix = computed<number | undefined>(() => {
  const p = SINCE_PRESETS.find(x => x.k === since.value)
  if (!p || !p.sec) return undefined
  return Math.floor(Date.now() / 1000) - p.sec
})

// ── 从主机监控曲线点尖峰带来的绝对时间窗（?at=unix 秒）──
// 后端 /logs/{id} 同时支持 since/until，故这里能做精确的「前后 5 分钟」，
// 不是用相对时间窗 approximations。历史曲线最多回看 90 天，超界或未来时间一律忽略。
const AT_WINDOW_SEC = 300
const route = useRoute()
const router = useRouter()
const atUnix = ref<number | null>(null)
const atSince = computed(() => atUnix.value == null ? undefined : atUnix.value - AT_WINDOW_SEC)
const atUntil = computed(() => atUnix.value == null ? undefined : atUnix.value + AT_WINDOW_SEC)
const readSince = computed(() => atSince.value ?? sinceUnix.value)

function applyAtQuery() {
  const raw = route.query.at
  const n = typeof raw === 'string' ? Number(raw) : NaN
  const now = Math.floor(Date.now() / 1000)
  atUnix.value = Number.isFinite(n) && n > 0 && n <= now && n >= now - 90 * 86400
    ? Math.floor(n) : null
}
function clearAt() {
  atUnix.value = null
  void router.replace({ path: route.path, query: { ...route.query, at: undefined } })
  load()
}

async function loadSources() {
  // 请求级门控：无可用日志源时 logs.read=no，源列表端点返 501
  if (!auth.supported(CAP.LOGS_READ)) return
  try {
    const r = await api.get<{ sources: Src[] }>(API.logs.sources())
    // 兜底后再取 .length：此前直接 `r.sources.length`，后端返 null 会抛
    // TypeError，被 catch 吞成一句错误文案，连"无日志源"都显示不出来
    const list = r.sources ?? []
    sources.value = list
    pickSource()
  } catch (e) { error.value = errorText(e) }
}

/**
 * 选出当前类别下的默认来源：已有选中且仍属于该类别就保留（切 Tab 回来不重置），
 * 否则取该类别第一个。没有可用源时清空正文，避免把上一类别的日志留在页面上。
 */
function pickSource() {
  const list = scopeSources.value
  if (cur.value && list.some(s => s.id === cur.value)) return
  if (follow.value) { follow.value = false; closeStream() }
  cur.value = list[0]?.id ?? ''
  if (!cur.value) {
    lines.value = []; rowStore.rebuild(lines.value)
    capped.value = false; error.value = ''; noMoreOlder.value = false
  }
}

// 请求序号：快速切换日志源/改过滤条件时，旧请求可能后到并覆盖新结果——
// 表现为"切到了 B 源，显示的却是 A 的内容"，且不会有任何报错提示。
let loadSeq = 0
/** 重新拉取「最新」一批日志（换源 / 改筛选 / 手动刷新都走这里，翻页游标随之归零）。 */
async function load() {
  if (!cur.value) return
  // 同上：直接读日志内容也受同一能力位守卫
  if (!auth.supported(CAP.LOGS_READ)) return
  const seq = ++loadSeq
  error.value = ''
  expandedGroups.value = new Set()
  olderUntil.value = 0
  noMoreOlder.value = false
  try {
    const r = await api.get<{ lines: Line[]; capped: boolean }>(API.logs.read(cur.value), {
      params: {
        lines: count.value,
        grep: grep.value || undefined,
        level: level.value || undefined,
        // 看历史窗口时不能再叠相对时间窗：那会把翻页钉死在"最近 N 小时"里
        since: olderUntil.value ? undefined : readSince.value,
        until: atUntil.value ?? (olderUntil.value || undefined),
      },
    })
    if (seq !== loadSeq) return   // 已有更新的请求在途，丢弃本次结果
    lines.value = (r.lines ?? []).map(withUid); capped.value = r.capped
    rowStore.rebuild(lines.value)
  } catch (e) {
    if (seq !== loadSeq) return
    error.value = errorText(e); lines.value = []; rowStore.rebuild(lines.value)
  }
}

/**
 * 向前翻一页：以当前**最早一条**的前 1 秒为 until，再取一批。
 *
 * 为什么不放宽行数上限：后端的 2000 行是内存保护（一行最长 4KB，再多会打爆低配
 * 机器的响应），靠调大上限来"看更早"是把风险转嫁给服务器。游标翻页在同样的
 * 内存占用下能看到任意早。
 */
async function loadOlder() {
  if (!cur.value || follow.value || atUnix.value != null) return
  const earliest = lines.value[0]
  if (!earliest?.ts) { noMoreOlder.value = true; return }
  const el = viewEl.value
  // 记录"距底部的距离"：prepend 会让内容变高，用它在插入后把视口放回原处；
  // 否则用户刚翻到的位置会被顶走（看起来像"点了没反应"）。
  const distFromBottom = el ? el.scrollHeight - el.scrollTop : 0
  loadingOlder.value = true
  error.value = ''
  try {
    // until 取**含**边界的那一秒：日志密度高时同一秒会有几十上百行，
    // 写成 `earliest - 1` 会把这一秒里没被上一批取到的行整段丢掉（丢数据比重复更难发现）。
    // 重叠部分在前端按 (ts, text) 去重。
    const r = await api.get<{ lines: Line[]; capped: boolean }>(API.logs.read(cur.value), {
      params: {
        lines: READ_MAX,
        grep: grep.value || undefined,
        level: level.value || undefined,
        until: earliest.ts,
      },
    })
    const got = (r.lines ?? []).map(withUid)
    // 去重键用 (ts, text)：同一秒内不同内容不会被误合；完全相同的重复行会合并——
    // 这是日志查看器的常见取舍（宁可少一行重复，也不能把整秒弄丢）。
    const seen = new Set(lines.value.map(l => `${l.ts ?? ''}\u0000${l.text}`))
    const fresh = got.filter(l => !seen.has(`${l.ts ?? ''}\u0000${l.text}`))
    if (!fresh.length) { noMoreOlder.value = true; return }
    lines.value = [...fresh, ...lines.value].slice(0, OLDER_KEEP_MAX)
    rowStore.rebuild(lines.value)
    olderUntil.value = earliest.ts
    await nextTick()
    if (viewEl.value && el) viewEl.value.scrollTop = viewEl.value.scrollHeight - distFromBottom
    viewport.sync()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loadingOlder.value = false
  }
}

/**
 * 实时跟随流：生命周期（重连计数 / 上限 / 卸载清理）在 useEventStream，
 * 本页只管新行怎么入列表、放弃后怎么提示（审计 P7：断线必须可见）。
 */
const stream = useEventStream({
  // 地址在 open 时求值：切源 / 改筛选后重开才带上新条件
  url: () => cur.value
    ? API.logs.stream(cur.value, grep.value || undefined, count.value, level.value || undefined, sinceUnix.value)
    : '',
  events: {
    log: (ev) => {
      try {
        const line = withUid(JSON.parse(ev.data) as Line)
        lines.value.push(line)
        rowStore.append(line)
        const drop = lines.value.length - MAX_KEEP
        if (drop > 0) {
          lines.value.splice(0, drop)
          rowStore.trimHead(drop)
        }
        scrollBottom()
      } catch { /* 忽略坏帧 */ }
    },
  },
  onGiveUp: (retries) => {
    const src = cur.value
    closeStream()
    follow.value = false
    error.value = `实时跟随已断开（连续 ${retries} 次重连失败）。请检查连接后重新点击「实时跟随」${src ? `（来源：${src}）` : ''}`
  },
})

function closeStream() {
  stream.close()
  if (scrollTimer) { clearTimeout(scrollTimer); scrollTimer = undefined }
}

/**
 * 滚动跟随节流（审计 P6）：高频日志下每条 SSE 事件都 nextTick 读
 * scrollHeight 是每秒数十次强制重排。改为 trailing 节流——100ms 内
 * 的多次新行只触发一次真实滚动。
 */
let scrollTimer: number | undefined
function scrollBottom() {
  if (scrollTimer) return
  scrollTimer = window.setTimeout(() => {
    scrollTimer = undefined
    void nextTick(() => {
      if (viewEl.value) viewEl.value.scrollTop = viewEl.value.scrollHeight
      // 窗口化后 scrollHeight 只是占位块算出的高度：滚到底还要把新的滚动位置读回来，
      // 否则窗口仍停在追加前那一段，看起来像"新行没显示"。
      viewport.sync()
    })
  }, 100)
}

/** 滚动即重算窗口：不重算就会滚出已渲染的那一段，看到空白 */
function onScroll() { viewport.sync() }

// ── 日志清理：文件类源原地清空；journald 源只能整体裁剪 ──
const canManage = computed(() => auth.can('system.manage'))
const pendingClear = ref(false)
const pendingVacuum = ref(false)
const keepDays = ref(7)
const clearBusy = ref(false)
function askClear() {
  if (!canManage.value || !cur.value || !isFileSource.value) return
  pendingClear.value = true
}
async function doClear() {
  if (!cur.value) return
  clearBusy.value = true
  try {
    await api.post(API.logs.clear(cur.value))
    pendingClear.value = false
    toast('已清空当前日志文件（原地截断，不影响正在写入的进程）')
    await load()
  } catch (e) {
    toast(`清空日志失败：${errorText(e)}`, 'err')
  } finally { clearBusy.value = false }
}
function askVacuum() {
  if (!canManage.value || !cur.value || isFileSource.value) return
  pendingVacuum.value = true
}
async function doVacuum() {
  clearBusy.value = true
  try {
    await api.post(API.logs.vacuum(), { keep_days: keepDays.value })
    pendingVacuum.value = false
    toast(`已裁剪系统日志（保留最近 ${keepDays.value} 天）`)
    await load()
  } catch (e) {
    toast(`裁剪系统日志失败：${errorText(e)}`, 'err')
  } finally { clearBusy.value = false }
}

/**
 * 下载当前日志源：沿用 grep / level / since 过滤，但**行数取后端上限 1 万**——
 * 下载是拿去做离线分析的，"只给我屏幕上这 2000 行"没有意义（此前传 count，
 * 而按钮提示写着上限 1 万，两者不一致）。
 */
function downloadLog() {
  if (!cur.value) return
  const p = new URLSearchParams({ lines: String(10000) })
  if (grep.value) p.set('grep', grep.value)
  if (level.value) p.set('level', level.value)
  if (sinceUnix.value) p.set('since', String(sinceUnix.value))
  window.location.href = `${API.logs.download(cur.value)}?${p.toString()}`
}

/** ② 复制当前视图：复制当前过滤（grep/level/since）+ 折叠后的可见文本，所见即所得 */
async function copyView() {
  // 复制的是**整份行模型**（含窗口外的行），不是屏幕上这一屏——否则复制出去的内容
  // 会随滚动位置漂移，而按钮的承诺是"当前过滤后的可见文本"。
  if (!rowStore.rows.length) return
  // 格式与界面渲染一致：时钟前缀 + 空格 + 文本（文件源无时间戳时前缀为空）
  const text = rowStore.rows.map(d => `${fmtDateTimeSec(d.line.ts)} ${d.line.text}`).join('\n')
  if (!(await copyText(text))) {
    // 不写 error 通道：错误条上的「重试」按钮是重新拉日志，与复制失败无关
    toast('复制失败：请手动选中日志文本后 Ctrl+C', 'warn')
    return
  }
  copyDone.value = true
  window.setTimeout(() => { copyDone.value = false }, 1500)
}

/** ③ 自动刷新：仅在非跟随模式生效；跟随由 SSE 实时推送，故二者互斥 */
function applyAutoRefresh() {
  if (autoTimer) { clearInterval(autoTimer); autoTimer = undefined }
  if (autoRefresh.value > 0 && !follow.value && cur.value) {
    // 已向前翻页时**不刷新**：历史不会变，而按最新视图重取会把翻出来的内容
    // 替换回单窗口（用户看到"翻的页白翻了"）。想看最新就点「刷新」。
    autoTimer = window.setInterval(() => { if (!olderUntil.value) void load() }, autoRefresh.value * 1000)
  }
}

interface LogStatsResp {
  source: string
  scanned: number
  capped: boolean
  buckets: number
  levels: { error: number; warn: number; info: number; debug: number; other: number }
  histogram: { start: number; end: number; count: number }[]
  top_patterns: { pattern: string; count: number }[]
}
const stats = ref<LogStatsResp | null>(null)
const showStats = ref(false)
const statBusy = ref(false)

/** 聚合统计：服务端单次最多扫 2000 行，结果是**概览**（pattern 归一化为启发式）。
 *  与筛选同口径：传入 level/since，统计结果反映当前筛选。 */
async function loadStats() {
  if (!cur.value) return
  statBusy.value = true
  error.value = ''
  try {
    stats.value = await api.get<LogStatsResp>(API.logs.stats(cur.value), {
      params: {
        lines: count.value,
        grep: grep.value || undefined,
        level: level.value || undefined,
        since: readSince.value,
      },
    })
  } catch (e) { error.value = errorText(e); stats.value = null }
  finally { statBusy.value = false }
}

function toggleStats() {
  showStats.value = !showStats.value
  if (showStats.value) loadStats()
}

/**
 * A8 重复行折叠：把相邻、文本完全相同的行归并为一段。
 * - repeat===1：原样渲染。
 * - repeat>1 且未展开：只渲染首行 + 「×N 展开」徽标。
 * - repeat>1 且已展开（点击徽标）：把该段逐行铺开。
 * 纯前端、零契约变更；折叠发生在「已按 level/since/grep 过滤后的 lines」之上，
 * 与统计口径天然一致。expandedGroups 以首行的稳定 uid 为键：跟随超过上限从头
 * splice 时下标会前移，但 uid 不变，用户展开的分组不会被错位收起或清空。
 *
 * 分组本身在 rowStore 里维护：实时追加只改尾部（见 logRows.ts），这里只在
 * 用户展开/收起、切换折叠开关时触发一次重建。
 */
function toggleGroup(uid: number) {
  const s = new Set(expandedGroups.value)
  if (s.has(uid)) s.delete(uid); else s.add(uid)
  expandedGroups.value = s
  rowStore.rebuild(lines.value)
}
// 折叠开关一改，整份行模型的分组口径就变了：重建一次（用户动作，不在追加路径上）
watch(foldRepeats, () => rowStore.rebuild(lines.value))

// 直方图按当前最大桶归一，避免单一尖峰把其余柱压平
const histMax = computed(() => Math.max(1, ...(stats.value?.histogram ?? []).map(b => b.count)))
const levelRows = computed(() => {
  const lv = stats.value?.levels
  if (!lv) return [] as { name: string; n: number }[]
  return ([['error', lv.error], ['warn', lv.warn], ['info', lv.info], ['debug', lv.debug], ['other', lv.other]] as const)
    .map(([name, n]) => ({ name, n }))
})
const levelTotal = computed(() => levelRows.value.reduce((s, r) => s + r.n, 0))

function openStream() {
  closeStream()
  if (!cur.value) return
  lines.value = []
  expandedGroups.value = new Set()
  rowStore.rebuild(lines.value)
  stream.open()
}

function toggleFollow() {
  follow.value = !follow.value
  if (follow.value) { applyAutoRefresh(); openStream() }
  else { closeStream(); applyAutoRefresh(); load() }
}

onMounted(() => { applyAtQuery(); void loadSources() })
// 卸载即断开 SSE 与节流定时器：实时跟随状态下切页/切 Tab 时，旧实例不释放会
// 一直保留一条 EventSource（后端对应一条 journalctl 跟随进程），属无界泄漏。
onUnmounted(() => { closeStream(); if (autoTimer) clearInterval(autoTimer); loadSeq++ })
// 切源：跟随中重开流，否则重新拉取
watch(cur, () => { if (follow.value) openStream(); else load() })
// 切类别（系统/应用/站点，同一组件复用于不同子路由）：重选默认源由 watch(cur) 触发读取
watch(() => props.scope, pickSource)
// 从监控页带新的 at 跳进来（同一组件复用，不会重新挂载）
watch(() => route.query.at, () => { applyAtQuery(); if (cur.value) load() })
// A8：改级别 / 时间筛选 → 重新拉取（筛选条件一并带进 stats 与 stream，口径一致）
watch([level, since], () => {
  expandedGroups.value = new Set()
  if (showStats.value) loadStats()
  if (follow.value) openStream()
  else if (cur.value) load()
})
// ③ 刷新间隔变更即重排定时器（跟随模式下 applyAutoRefresh 内部会清空）
watch(autoRefresh, applyAutoRefresh)

const canView = computed(() => auth.enabled(CAP.LOGS_READ, 'log.view'))
</script>

<template>
  <div>
    <div class="tools-row">
      <!-- 筛选控件靠左、操作按钮靠右，两组分开对齐：操作按钮包成单个 .tools-actions
           flex 项用 margin-left:auto 推右，整组换行后仍靠右；若改用 .spacer，窄屏时
           spacer 留在上一行、按钮组掉到下一行左侧（参 FilesView 的同类处理）。 -->
      <select v-model="cur" class="ctl source-ctl" :disabled="!canView || !scopeSources.length"
              :title="scopeSources.length ? '切换日志来源' : emptyMeta.title">
        <!-- 无来源时若一个 option 都没有，原生 select 会塌成只剩箭头的细条：
             既看不出这是什么控件，也点不开（disabled 且无可选项）。
             这里给禁用的占位文案，保持控件宽度与「为什么没得选」的可读性。 -->
        <option v-if="!scopeSources.length" value="" disabled>暂无可选来源</option>
        <option v-for="s in scopeSources" :key="s.id" :value="s.id">{{ s.label }}</option>
      </select>
      <select v-model="level" class="ctl" :disabled="!canView" title="按级别筛选（与统计同口径）">
        <option v-for="o in LEVELS" :key="o.v" :value="o.v">{{ o.label }}</option>
      </select>
      <select v-model="since" class="ctl" :disabled="!canView || isFileSource || atUnix != null"
              :title="atUnix != null ? '已定位到监控曲线的时间点，清除定位后可再选相对窗口' : (isFileSource ? '该日志源无时间戳，时间筛选不适用' : '按相对时间窗口筛选（仅 journald 源有效）')">
        <option v-for="o in SINCE_PRESETS" :key="o.k" :value="o.k">{{ o.label }}</option>
      </select>
      <input v-model="grep" class="ctl grep" placeholder="过滤（普通文本，非正则）" @keyup.enter="follow ? openStream() : load()" />
      <select v-model.number="count" class="ctl" :disabled="follow" @change="load()">
        <option :value="100">100 行</option>
        <option :value="500">500 行</option>
        <option :value="2000">2000 行（上限）</option>
      </select>
      <select v-model.number="autoRefresh" class="ctl" :disabled="follow" @change="applyAutoRefresh" title="非跟随模式下自动刷新间隔（跟随模式实时刷新）">
        <option :value="0">不刷新</option>
        <option :value="3">每 3 秒</option>
        <option :value="5">每 5 秒</option>
        <option :value="10">每 10 秒</option>
      </select>
      <label class="ctl chk" :class="{ on: foldRepeats }" title="折叠相邻重复行">
        <input type="checkbox" v-model="foldRepeats" /> 折叠重复
      </label>
      <label class="ctl chk" :class="{ on: wrapLines }" title="长行自动换行（默认横向滚动）">
        <input type="checkbox" v-model="wrapLines" /> 自动换行
      </label>
      <div class="tools-actions">
        <button class="btn-primary" :class="{ active: follow }" :disabled="!canView || atUnix != null"
          :title="atUnix != null ? '历史时间点不支持实时跟随，请先清除定位'
            : (canView ? (follow ? '停止实时跟随，回到一次性读取' : '实时跟随：实时显示新日志') : '无 log.view 权限')"
          :aria-label="follow ? '停止跟随' : '实时跟随'" @click="toggleFollow">
          <Icon name="bolt" :size="15" /><span class="tool-label">{{ follow ? '停止跟随' : '实时跟随' }}</span>
        </button>
        <RefreshBtn :disabled="!canView || follow"
          :title="!canView ? '无 log.view 权限' : (follow ? '实时跟随中无需手动刷新' : '')" @click="load()" />
        <!-- 向前翻：以当前最早一条为界再取一批（见 loadOlder 注释）。上限不放大是因为
             2000 行是服务端的内存保护——靠游标翻页在同样内存下能看到任意早。 -->
        <button class="btn-ghost" :disabled="!canView || follow || !cur || atUnix != null ||
          !lines.length || loadingOlder || noMoreOlder"
          :title="atUnix != null ? '已定位到历史时间点，请先清除定位'
            : follow ? '实时跟随中不支持向前翻'
            : noMoreOlder ? '已到该日志源的最早记录（或 journald 保留期起点）'
            : '向前再取最多 2000 行（以当前最早一条为界）'"
          :aria-label="loadingOlder ? '加载中' : '加载更早'"
          @click="loadOlder">
          <Icon name="chevron" :size="15" /><span class="tool-label">{{ loadingOlder ? '加载中…' : '加载更早' }}</span>
        </button>
        <button class="btn-ghost" :class="{ active: showStats }" :disabled="!canView || follow || !cur || atUnix != null" :title="atUnix != null ? '历史时间点下不提供统计' : '聚合统计：level 分布 + 时间直方图 + 高频模式（最多扫 2000 行，随当前筛选）'" aria-label="统计" @click="toggleStats">
          <Icon name="chart" :size="15" /><span class="tool-label">统计</span>
        </button>
        <button class="btn-ghost" :disabled="!canView || follow || !cur || atUnix != null" :title="atUnix != null ? '历史时间点下不提供下载' : '按当前过滤条件下载（最多 10000 行 / 8MB，与视图行数无关）'" aria-label="下载" @click="downloadLog">
          <Icon name="download" :size="15" /><span class="tool-label">下载</span>
        </button>
        <button v-if="canManage && isFileSource" class="btn-ghost btn-sm danger" :disabled="!cur || clearBusy"
          title="清空当前站点日志文件（原地截断不删文件，不影响正在写入的进程）"
          aria-label="清空当前日志" @click="askClear">
          <Icon name="trash" :size="15" /><span class="tool-label">清空日志</span>
        </button>
        <button v-if="canManage && !isFileSource" class="btn-ghost btn-sm danger" :disabled="!cur || clearBusy"
          title="裁剪系统 journald 日志（保留最近 N 天，影响系统全部日志，不可按单源恢复）"
          aria-label="裁剪系统日志" @click="askVacuum">
          <Icon name="trash" :size="15" /><span class="tool-label">裁剪日志</span>
        </button>
        <button class="btn-ghost" :disabled="!canView || follow || !cur" :title="copyDone ? '已复制当前可见文本' : '复制当前过滤后的可见文本'" :aria-label="copyDone ? '已复制' : '复制'" @click="copyView">
          <Icon name="copy" :size="15" /><span class="tool-label">{{ copyDone ? '已复制' : '复制' }}</span>
        </button>
      </div>
    </div>

    <EmptyState v-if="!auth.supported(CAP.LOGS_READ)"
      title="当前环境不支持日志查看"
      :reason="auth.capabilities[CAP.LOGS_READ]?.reason ?? undefined" />

    <template v-else>
      <p v-if="error" class="err" role="alert">{{ error }}<button class="btn-ghost btn-sm err-retry" type="button" @click="load()">重试</button></p>
      <p v-if="atUnix" class="note" role="status">
        已定位到 {{ fmtDateTime(atUnix) }} 前后 5 分钟的日志（来自主机监控曲线）。
        <button class="link-btn" type="button" @click="clearAt">返回全部时间</button>
      </p>
      <p v-if="capped" class="warn">
        已达单次读取上限（2000 行）——日志早于第一条的仍在服务器上，点上方「加载更早」继续往前翻。
      </p>
      <p v-if="olderUntil && lines.length" class="note">
        已向前翻页 · 当前最早一条 {{ fmtDateTimeSec(lines[0].ts) }}
        <!-- 保留上限的括注说明收进气泡：它解释的是"为什么会这样"（列表只留 N 行），
             不是数据会丢的结论——刷新即回到最新视图，故可折叠。 -->
        <HintTip v-if="lines.length >= OLDER_KEEP_MAX"
          :text="`（列表已保留 ${OLDER_KEEP_MAX} 行上限，继续向前翻会丢弃较新部分；刷新即回到最新视图）`"
          label="翻页保留上限说明" />
      </p>
      <p v-if="noMoreOlder" class="note">已到该日志源的最早记录（或 journald 保留期起点），没有更早的内容了。</p>
      <p v-if="follow" class="live"><span class="dot live-dot" /> 实时跟随中…（新行自动追加）</p>

      <section v-if="showStats" class="stats">
        <div v-if="statBusy" class="muted">统计中…</div>
        <template v-else-if="stats">
          <div class="stats-head">
            <span>扫描 <b>{{ stats.scanned }}</b> 行<span v-if="stats.capped">（已触 2000 行上限）</span></span>
            <span class="muted">来源 {{ stats.source }}</span>
          </div>
          <div class="lv-rows">
            <div v-for="r in levelRows" :key="r.name" class="lv-row" :class="r.name">
              <span class="lv-name">{{ r.name }}</span>
              <span class="lv-bar"><i :style="{ width: levelTotal ? (r.n / levelTotal * 100) + '%' : '0%' }" /></span>
              <span class="lv-n">{{ r.n }}</span>
            </div>
          </div>
          <div v-if="stats.histogram.length" class="hist">
            <div v-for="(b, i) in stats.histogram" :key="i" class="hist-bar"
                 :title="`${fmtDateTime(b.start)} → ${fmtDateTime(b.end)}：${b.count} 行`">
              <i :style="{ height: Math.max(2, (b.count / histMax) * 100) + '%' }" />
            </div>
          </div>
          <p v-else class="muted">该日志源无时间戳，无法生成时间分布</p>
          <div v-if="stats.top_patterns.length" class="pats">
            <div class="pats-title">高频消息模式
              <!-- 标题旁的括注说明收进气泡：「归一」是什么意思点开就知道，不必占一整行 -->
              <HintTip text="（数字/引号内容已归一）" label="高频消息模式说明" />
            </div>
            <div v-for="(p, i) in stats.top_patterns" :key="i" class="pat">
              <span class="pat-n">{{ p.count }}×</span>
              <!-- pattern 通常很长且被 ellipsis 截断，完整值走 title 悬停 -->
              <code class="pat-t" :title="p.pattern">{{ p.pattern }}</code>
            </div>
          </div>
          <p v-else class="muted">无出现 ≥2 次的消息模式</p>
        </template>
      </section>

      <!-- 窗口化渲染：只渲染可视区附近的行（windowRows），未渲染的行用上下占位块
           撑出完整滚动高度。整行写成一行是有意的——<pre> 内换行会被当成真实空行。 -->
      <pre ref="viewEl" class="view" :class="{ wrap: wrapLines }" @scroll="onScroll"><div v-if="padTop" class="log-pad" :style="{ height: `${padTop}px` }"></div><code v-for="d in windowRows" :key="d.line.uid" :data-row-uid="d.line.uid" :class="d.line.level?.toLowerCase()"><span class="ts" :title="fmtDateTimeSec(d.line.ts)">{{ fmtLogStamp(d.line.ts) }}</span> {{ d.line.text }}<button v-if="d.repeat > 1 && d.collapsed" class="fold-badge" type="button" @click="toggleGroup(d.line.uid)" :title="`展开重复的 ${d.repeat} 行`">×{{ d.repeat }} 展开</button></code><div v-if="padBottom" class="log-pad" :style="{ height: `${padBottom}px` }"></div></pre>
      <!-- 无来源比「无匹配日志」更需要解释：分清楚是环境没有日志源，还是过滤后为空 -->
      <EmptyState v-if="!scopeSources.length" :title="emptyMeta.title" :hint="emptyMeta.hint" />
      <EmptyState v-else-if="!lines.length && !error" :title="follow ? '等待新日志…' : '无匹配日志'" />
    </template>
    <ConfirmDialog :open="pendingClear" danger title="清空当前日志"
      :detail="`确认清空当前日志源「${curSource?.label ?? cur}」？仅原地截断该日志文件，不删除文件本身，不影响正在写入的进程；此操作不可恢复。`"
      @confirm="doClear" @cancel="pendingClear = false" />
    <ConfirmDialog :open="pendingVacuum" danger title="裁剪系统日志"
      :detail="`将裁剪系统全部 journald 日志，仅保留最近 ${keepDays} 天。journald 不能按单个来源删除，此操作会影响系统其它服务的历史日志且不可恢复。`"
      @confirm="doVacuum" @cancel="pendingVacuum = false">
      <label class="vacuum-days">保留天数
        <select v-model.number="keepDays" aria-label="保留天数">
          <option :value="7">7 天</option>
          <option :value="14">14 天</option>
          <option :value="30">30 天</option>
          <option :value="90">90 天</option>
        </select>
      </label>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
/* 日志视图主体：此前无任何规则，2000 行直接撑开整页，scrollBottom() 对
   不可滚动元素无效（实时跟随失效）。限定高度 + 自身滚动后跟随才生效。 */
.view {
  /* 类名与全局页面根容器 .view 同名：全局是 flex column + gap，本元素是 <pre>
     日志正文，必须压回 block，否则日志行被 flex 化并插入行间距。 */
  display: block;
  max-height: 58vh;
  overflow: auto;
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--c-border);
  border-radius: var(--radius-sm);
  background: var(--c-surface-2);
  font-size: var(--fs-12);
  line-height: 1.55;
}
/* 一行一个块盒：窗口化按行高算偏移与占位，行内盒（inline）的高度测不准；
   块级化之后软换行也能被 offsetHeight 如实测出来。 */
.view code { display: block; }
/* 窗口上下占位：把未渲染行的空间留出来，滚动条才代表完整日志长度。
   高度由 logWindow 计算（已渲染行的实测/估计高度之和），随滚动实时变化。 */
.log-pad { width: 100%; pointer-events: none; }
/* 时间戳：月日 + 秒（MM-DD HH:MM:SS）——等宽数字避免每行抖动；
   退到次要色，正文才是读日志时要看的。完整年份走 title。 */
.ts { color: var(--c-text-dim); font-variant-numeric: tabular-nums; }
/* 重复行折叠徽标：行内小按钮，点击铺开该段 */
.fold-badge {
  margin-left: 8px;
  padding: 0 7px;
  height: 18px;
  line-height: 18px;
  border-radius: 999px;
  border: 1px solid var(--c-border);
  background: var(--c-surface);
  color: var(--c-text-dim);
  font-size: var(--fs-12);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.fold-badge:hover { border-color: var(--c-primary); color: var(--c-primary); }
/* 操作按钮整组靠右：单个 flex 项 + margin-left:auto 把它推到行尾。整组换行时
   仍靠右；组内按钮不收缩，避免「实时跟随」等文字被压窄折行撑高整行。 */
.tools-actions { display: flex; align-items: center; gap: 12px; margin-left: auto; flex-wrap: wrap; justify-content: flex-end; }
.tools-actions > * { flex-shrink: 0; }
/* 收字规则见 main.css 的 `.tool-label`（≤1400 只留图标）：本行控件多（6 个下拉/输入
   + 2 个勾选 + 5 个按钮 + 刷新），文字态在 1440 视口下整组会折到第二行；收字后每个
   按钮约 105→43px。⚠ 可访问名称 = aria-label（短名），悬停 = title（长解释），别删。 */
.ctl { width: auto; min-width: 0; }
/* 来源下拉：无来源时原生 select 没有 option，宽度会塌成箭头大小（实测只剩 ~15px，
   看不出是下拉、也点不开）。给它一个可读的宽度区间，并在模板里放禁用占位项，
   保证「系统/应用/网站」三类 Tab 的起始控件外观与行为一致。 */
.ctl.source-ctl { min-width: 190px; max-width: 280px; }
.ctl.chk { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-12); color: var(--c-text-dim); user-select: none; }
.ctl.chk.on { color: var(--c-text); }
.ctl.chk input { width: auto; }
.note { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  margin: 0 0 8px; padding: 8px 10px; font-size: var(--fs-12-5); color: var(--c-text);
  background: var(--c-info-soft); border: 1px solid var(--c-border); border-radius: var(--radius-xs); }
.link-btn { padding: 0; border: 0; background: none; color: var(--c-primary); font: inherit; font-weight: 600; cursor: pointer; }
.link-btn:hover { text-decoration: underline; }
.live { display: flex; align-items: center; gap: 7px; color: var(--c-ok); font-size: var(--fs-12-5); margin: 0 0 8px; }
.stats { border: 1px solid var(--c-border); border-radius: var(--radius-sm); padding: 12px 14px; margin: 0 0 10px; }
.stats .muted { color: var(--c-text-mute); font-size: var(--fs-12-5); }
.stats-head { display: flex; justify-content: space-between; font-size: var(--fs-12-5); margin-bottom: 10px; }
.lv-rows { display: grid; gap: 5px; margin-bottom: 12px; }
.lv-row { display: grid; grid-template-columns: 44px 1fr 44px; align-items: center; gap: 8px; font-size: var(--fs-12); }
.lv-name { text-transform: uppercase; letter-spacing: .04em; color: var(--c-text-mute); }
.lv-bar { height: 6px; border-radius: 999px; background: var(--c-border); overflow: hidden; }
/* 级别色一律走 token。此前 info/debug 直接抄了暗色图表色板的字面量
   （#4ea1ff / #b48cff），默认档抄了 #4cd07d —— 而 main.css 的亮色主题会把
   --chart-* 换成另一组值，于是亮色主题下日志级别与全站语义脱节（且这几处
   永远不会跟着主题变）。error/warn 本来就走 --c-danger/--c-warn，这里补齐。 */
.lv-bar > i { display: block; height: 100%; border-radius: 999px; background: var(--c-ok); }
.lv-row.error .lv-name { color: var(--c-danger); }
.lv-row.error .lv-bar > i { background: var(--c-danger); }
.lv-row.warn .lv-name { color: var(--c-warn); }
.lv-row.warn .lv-bar > i { background: var(--c-warn); }
.lv-row.info .lv-name { color: var(--chart-net-in); }
.lv-row.info .lv-bar > i { background: var(--chart-net-in); }
.lv-row.debug .lv-name { color: var(--chart-load); }
.lv-row.debug .lv-bar > i { background: var(--chart-load); }
.lv-n { text-align: right; font-variant-numeric: tabular-nums; }
.hist { display: flex; align-items: flex-end; gap: 3px; height: 64px; margin-bottom: 12px; }
.hist-bar { flex: 1; height: 100%; display: flex; align-items: flex-end; }
.hist-bar > i { display: block; width: 100%; background: linear-gradient(180deg, var(--chart-net-in), var(--chart-mem)); border-radius: 2px 2px 0 0; }
.pats-title { font-size: var(--fs-12); color: var(--c-text-mute); margin-bottom: 6px; }
.pat { display: flex; gap: 8px; align-items: baseline; font-size: var(--fs-12); padding: 3px 0; }
.pat-n { flex: 0 0 38px; text-align: right; color: var(--c-warn); font-variant-numeric: tabular-nums; }
.pat-t { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--c-text-mute); }
.live-dot { animation: pulse 1.4s ease-in-out infinite; }
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: .3; } }
/* ① 日志正文按级别着色：此前只有统计面板（.lv-row.*）有配色，正文行无视觉区分。
   走主题 token，随亮/暗主题联动；warn 此前靠全局 .warn 偶然上色，这里统一收口。 */
.view code.error { color: var(--c-danger); }
.view code.warn  { color: var(--c-warn); }
.view code.info  { color: var(--chart-net-in); }
.view code.debug { color: var(--chart-load); }
/* 软换行开关：开启后长行折行而非横向滚动 */
.view.wrap { white-space: pre-wrap; word-break: break-word; }
.vacuum-days { display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-13); }
.vacuum-days select { width: auto; }
</style>
