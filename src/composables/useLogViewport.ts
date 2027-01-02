/**
 * 日志正文的滚动 / 窗口状态（DOM 测量在这里，纯计算在 logRows.ts）。
 *
 * 只负责三件事：
 * 1. 读滚动容器的 scrollTop / clientHeight / 行高，交给 logWindow 算出要渲染哪一段；
 * 2. 软换行下行高不统一，渲染后逐行实测并记账，占位高度才与真实内容对齐
 *    （不换行时每行恒为一行高，直接跳过——滚动时反复读布局很贵）；
 * 3. 容器尺寸变化（窗口缩放、Tab 切换）后重新量一次，避免窗口算少留下空白。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import { logWindow, type LogRow } from './logRows'

export interface LogViewportOptions {
  /** 行模型（原地更新，靠 version 通知变化） */
  rows: () => LogRow[]
  version: Ref<number>
  /** 软换行开关：开启后行高不再统一，需要逐行实测 */
  wrap: () => boolean
  /** 贴底模式（实时跟随）：窗口钉在尾部，追加时自动跟到最新一行 */
  pinned: () => boolean
  /** 滚动容器（日志正文 <pre>） */
  getEl: () => HTMLElement | null
}

export function useLogViewport(opts: LogViewportOptions) {
  const scrollTop = ref(0)
  const viewportHeight = ref(0)
  const rowHeight = ref(19)
  // 实测高度的变更计数：只用来让窗口重算，不必把整本高度账做成响应式
  const measureTick = ref(0)
  // uid → 实测行高（仅软换行模式有意义）
  const book = new Map<number, number>()
  let observer: ResizeObserver | null = null

  function readMetrics() {
    const el = opts.getEl()
    if (!el) return
    const cs = getComputedStyle(el)
    const lineHeight = Number.parseFloat(cs.lineHeight)
    const fontSize = Number.parseFloat(cs.fontSize)
    // 行高一律取 computed style，不在这里写死常量：CSS 改了而这里不变就是窗口错位
    rowHeight.value = lineHeight > 0 ? lineHeight : (fontSize > 0 ? fontSize * 1.55 : 19)
    viewportHeight.value = el.clientHeight || 0
    scrollTop.value = el.scrollTop || 0
  }

  /** 渲染后逐行实测高度（仅软换行）：单行模式下行高统一，不需要读布局 */
  function measureRows() {
    const el = opts.getEl()
    if (!el || !opts.wrap()) return
    let changed = false
    for (const code of Array.from(el.querySelectorAll<HTMLElement>('[data-row-uid]'))) {
      const uid = Number(code.dataset.rowUid)
      const height = code.offsetHeight
      if (!(uid > 0) || !(height > 0)) continue
      if (Math.abs((book.get(uid) ?? 0) - height) > 0.5) {
        book.set(uid, height)
        changed = true
      }
    }
    // 记账只对「当前在册的行」有意义：实时跟随会不断换行，旧 uid 越积越多，
    // 超过在册行数 4 倍就清空退回行高估计，比留一份无限增长的 Map 划算。
    if (book.size > 4 * Math.max(1, opts.rows().length)) {
      book.clear()
      changed = true
    }
    if (changed) measureTick.value += 1
  }

  /** 读一次滚动 / 尺寸状态，并在这一帧渲染完成后补测行高 */
  function sync() {
    readMetrics()
    void nextTick(measureRows)
  }

  const win = computed(() => {
    const rows = opts.rows()
    opts.version.value // 依赖：行模型变化（重建 / 追加 / 裁剪）
    measureTick.value // 依赖：实测行高变化
    return logWindow({
      rowCount: rows.length,
      scrollTop: scrollTop.value,
      viewportHeight: viewportHeight.value,
      rowHeight: rowHeight.value,
      pinned: opts.pinned(),
      measured: (index) => {
        const row = rows[index]
        return row ? book.get(row.line.uid) ?? 0 : 0
      },
    })
  })

  const visible = computed(() => {
    const w = win.value
    return opts.rows().slice(w.start, w.end)
  })

  // 换行开关会整批改变行高：已测的那本账全部作废
  watch(() => opts.wrap(), () => {
    book.clear()
    measureTick.value += 1
    sync()
  })

  onMounted(() => {
    void nextTick(() => {
      readMetrics()
      if (typeof ResizeObserver === 'undefined') return
      const el = opts.getEl()
      if (!el) return
      observer = new ResizeObserver(() => { readMetrics(); measureRows() })
      observer.observe(el)
    })
  })
  onUnmounted(() => {
    observer?.disconnect()
    observer = null
  })

  return {
    /** 当前要渲染的行（可视区 + 上下缓冲） */
    visible,
    /** 上下未渲染行的占位高度（px），撑出完整滚动高度 */
    padTop: computed(() => win.value.padTop),
    padBottom: computed(() => win.value.padBottom),
    sync,
    measureRows,
  }
}
