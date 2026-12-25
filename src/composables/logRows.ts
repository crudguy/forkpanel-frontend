/**
 * 日志正文的行模型与可视窗口计算（纯逻辑，不碰 DOM）。
 *
 * 为什么必须拆开：日志页此前把「过滤 + 折叠」写成一个 computed，每来一行 SSE
 * 就把整张表（最多 2 万行）重新分组、重建全部行对象，再把 2 万行塞进 DOM——
 * 实时跟随几十秒后就明显卡顿。这里把两件事分治：
 *
 * 1. 行模型只在「换源 / 翻页 / 改筛选 / 改折叠」时 rebuild，实时追加走 append：
 *    只动尾部一行（或尾部折叠分组的计数），其余行对象原样保留，不整表重建。
 * 2. 渲染只取可视区附近的窗口（logWindow），未渲染的行用上下占位块撑出高度，
 *    使 DOM 行数与日志总行数彻底脱钩。
 */
import { ref, type Ref } from 'vue'

export interface LogTextLine {
  ts: number | null
  level: string | null
  text: string
}

/** 入站时分配的稳定 uid：超过保留上限从头裁剪后下标会前移，uid 不会 */
export interface LogRowLine extends LogTextLine { uid: number }

export interface LogRow {
  line: LogRowLine
  /** 该行代表的相邻重复行数（折叠关闭时恒为 1） */
  repeat: number
  /** 折叠中（只渲染首行 + ×N 徽标） */
  collapsed: boolean
}

export interface LogRowStoreOptions {
  /** 相邻重复行折叠开关 */
  fold: () => boolean
  /** 已手动展开的分组（键 = 分组首行 uid） */
  expanded: () => ReadonlySet<number>
}

export interface LogRowStore {
  /** 行模型。内部原地更新，改动靠 version 通知，不要把它当不可变快照缓存 */
  rows: LogRow[]
  version: Ref<number>
  rebuild(lines: LogRowLine[]): void
  append(line: LogRowLine): void
  trimHead(count: number): void
}

export function createLogRowStore(opts: LogRowStoreOptions): LogRowStore {
  const rows: LogRow[] = []
  const version = ref(0)

  /** 全量（重）建：换源 / 翻页 / 改筛选 / 改折叠时才走这里 */
  function rebuild(lines: LogRowLine[]) {
    rows.length = 0
    const fold = opts.fold()
    const expanded = opts.expanded()
    let i = 0
    while (i < lines.length) {
      // 折叠关闭时 j 始终为 i+1：每个分组恰好一行，repeat 恒为 1
      let j = i + 1
      if (fold) {
        while (j < lines.length && lines[j].text === lines[i].text) j += 1
      }
      const repeat = j - i
      const collapsed = repeat > 1 && !expanded.has(lines[i].uid)
      rows.push({ line: lines[i], repeat, collapsed })
      if (!collapsed) {
        for (let k = i + 1; k < j; k += 1) rows.push({ line: lines[k], repeat: 1, collapsed: false })
      }
      i = j
    }
    version.value += 1
  }

  /**
   * 追加一行（实时跟随的唯一入口）：只用尾部信息，不扫整张表。
   *
   * 与 rebuild 的分组口径一致：同文本的相邻行归为一组，重复计数加在尾部那一行上。
   * 边界情形——用户手动展开了尾部那一组、之后又来了同样的行：rebuild 会按「组首
   * uid」判断是否展开，而尾部单行的 uid 不在 expanded 里，于是新增的这段重新折叠成
   * 一个新的 ×N 徽标。点开它即触发 rebuild，整段会按组首 uid 合并展开，自动收敛。
   */
  function append(line: LogRowLine) {
    const last = rows[rows.length - 1]
    if (last && opts.fold() && last.line.text === line.text) {
      last.repeat += 1
      last.collapsed = !opts.expanded().has(last.line.uid)
      if (!last.collapsed) rows.push({ line, repeat: 1, collapsed: false })
    } else {
      rows.push({ line, repeat: 1, collapsed: false })
    }
    version.value += 1
  }

  /** 从头部裁掉 count 行（跟随超过保留上限时调用）；折叠分组按组内行数计 */
  function trimHead(count: number) {
    let left = Math.max(0, Math.floor(count))
    while (left > 0 && rows.length) {
      const first = rows[0]
      if (first.repeat <= left) {
        left -= first.repeat
        rows.shift()
      } else {
        // 只裁掉分组的一部分：保留该组、减少计数即可。为这一组重排整张表等于
        // 又回到全量重建，而这种情形只在「保留上限恰好切在一组重复行中间」时出现。
        first.repeat -= left
        left = 0
      }
    }
    version.value += 1
  }

  return { rows, version, rebuild, append, trimHead }
}

/** 可视高度取不到时（尚未布局 / 无布局引擎的单测环境）按这个值估算一屏 */
export const VIEWPORT_FALLBACK_PX = 600
/** 窗口行数硬上限：无论视口与行高怎么变，单帧渲染的行数都不会超过它 */
export const MAX_WINDOW_ROWS = 600
/** 默认在可视区上下各多渲染几行，覆盖滚动条、亚像素与快速滚动 */
const DEFAULT_OVERSCAN = 8

export interface LogWindowInput {
  /** 逻辑行总数（行模型里的行数，不是原始日志行数） */
  rowCount: number
  /** 当前纵向滚动位置（px） */
  scrollTop: number
  /** 可视高度（px，滚动容器的 clientHeight） */
  viewportHeight: number
  /** 单行高度（px）：未实测行的估计值 */
  rowHeight: number
  /** 第 index 行的实测高度，0/缺失表示未实测（软换行下行高不统一，才需要实测） */
  measured?: (index: number) => number
  /** 可视区上下各多渲染几行 */
  overscan?: number
  /** 贴底模式：窗口钉在尾部（实时跟随），追加时自动跟到最新一行 */
  pinned?: boolean
}

export interface LogWindow {
  /** 窗口首行下标（含） */
  start: number
  /** 窗口末行下标（不含） */
  end: number
  /** 窗口上方未渲染行的占位高度（px） */
  padTop: number
  /** 窗口下方未渲染行的占位高度（px） */
  padBottom: number
}

function positive(v: number, fallback: number): number {
  return Number.isFinite(v) && v > 0 ? v : fallback
}

export function logWindow(input: LogWindowInput): LogWindow {
  const rowCount = Math.max(0, Math.floor(input.rowCount))
  if (!rowCount) return { start: 0, end: 0, padTop: 0, padBottom: 0 }

  const rowHeight = positive(input.rowHeight, 19)
  const viewportHeight = positive(input.viewportHeight, VIEWPORT_FALLBACK_PX)
  const scrollTop = Math.max(0, positive(input.scrollTop, 0))
  const overscan = Math.max(0, Math.floor(positive(input.overscan ?? DEFAULT_OVERSCAN, DEFAULT_OVERSCAN)))
  const measured = input.measured ?? (() => 0)
  const heightOf = (index: number) => positive(measured(index), rowHeight)
  const buffer = overscan * rowHeight

  let start = 0
  let end = rowCount
  if (input.pinned) {
    // 贴底：从尾部倒推一屏 + 上下缓冲。追加一行时窗口整体后移，无需依赖滚动位置
    let acc = 0
    let i = rowCount
    while (i > 0 && acc < viewportHeight + buffer * 2) {
      i -= 1
      acc += heightOf(i)
    }
    start = i
    end = rowCount
  } else {
    // 按累计高度找可见区起点：含软换行的不等高行也落在正确位置
    let acc = 0
    const target = Math.max(0, scrollTop - buffer)
    while (start < rowCount - 1 && acc + heightOf(start) <= target) {
      acc += heightOf(start)
      start += 1
    }
    const limit = scrollTop + viewportHeight + buffer
    let accEnd = acc
    end = start
    while (end < rowCount && accEnd < limit && end - start < MAX_WINDOW_ROWS) {
      accEnd += heightOf(end)
      end += 1
    }
    if (end <= start) end = Math.min(rowCount, start + 1)
  }
  if (end - start > MAX_WINDOW_ROWS) {
    if (input.pinned) start = end - MAX_WINDOW_ROWS
    else end = start + MAX_WINDOW_ROWS
  }

  let padTop = 0
  for (let i = 0; i < start; i += 1) padTop += heightOf(i)
  let padBottom = 0
  for (let i = end; i < rowCount; i += 1) padBottom += heightOf(i)
  return { start, end, padTop, padBottom }
}
