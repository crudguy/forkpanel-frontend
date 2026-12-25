// @vitest-environment jsdom
/**
 * 日志页窗口化渲染的行为判据（DOM + 行模型两条线）。
 *
 * 为什么要有这一组：2 万行进 DOM 时页面「看起来正常」，只是越用越卡——没有报错、
 * 没有失败请求，靠人眼和普通单测都发现不了。这里钉住两条：
 * - 大量行时 DOM 里的行数有上限（且存在占位块撑出完整滚动高度）；
 * - 实时跟随的追加只走增量（不触发整表重建），DOM 行数同样封顶。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import LogsView from './LogsView.vue'
import { API } from '@/api/endpoints'
import { mountView } from '@/test/mount'
import type { LogRowStore } from '@/composables/logRows'

// 只在测试里给行模型的 rebuild 套计数器：生产代码不带测试专用字段
const spy = vi.hoisted(() => ({ stores: [] as unknown[], rebuilds: 0 }))

vi.mock('@/composables/logRows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/composables/logRows')>()
  return {
    ...actual,
    createLogRowStore: (opts: Parameters<typeof actual.createLogRowStore>[0]) => {
      const store = actual.createLogRowStore(opts)
      const rebuild = store.rebuild
      store.rebuild = (lines) => { spy.rebuilds += 1; rebuild(lines) }
      spy.stores.push(store)
      return store
    },
  }
})

class FakeES {
  static last: FakeES | null = null
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  listeners: Record<string, (ev: MessageEvent) => void> = {}
  closed = false
  constructor(readonly url: string) { FakeES.last = this }
  addEventListener(t: string, fn: (ev: MessageEvent) => void) { this.listeners[t] = fn }
  close() { this.closed = true }
  emit(t: string, data: unknown) {
    if (this.closed) return
    this.listeners[t]?.({ data: JSON.stringify(data) } as MessageEvent)
  }
}
vi.stubGlobal('EventSource', FakeES)

beforeEach(() => { FakeES.last = null })

const TOTAL = 20000
const many = Array.from({ length: TOTAL }, (_, i) => ({
  ts: 1_700_000_000 + i, level: 'info', text: `row ${i}`,
}))

async function mountLogs() {
  return mountView({
    component: LogsView,
    perms: ['log.view'],
    routes: {
      [API.logs.sources()]: { sources: [{ id: 'system', label: 'System', kind: 'system' }] },
      [API.logs.read('system')]: { lines: many, capped: true },
    },
  })
}

function viewOf(host: HTMLElement): HTMLElement {
  const el = host.querySelector<HTMLElement>('.view')
  if (!el) throw new Error('找不到日志正文容器 .view（定位失效会静默空集通过）')
  return el
}

describe('日志页 · 窗口化渲染', () => {
  it('2 万行时 DOM 行数封顶，未渲染的行用占位块撑出滚动高度', async () => {
    const m = await mountLogs()
    const view = viewOf(m.host)

    const rows = view.querySelectorAll('code')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(300)
    expect(rows.length).toBeLessThan(TOTAL / 10)

    // 没有占位块，滚动条只剩"已渲染的几十行"，翻不到后面的日志
    const pads = view.querySelectorAll('.log-pad')
    expect(pads.length).toBeGreaterThan(0)
    expect(m.host.textContent).toContain('row 0')
    // 靠后的行没有进 DOM：这正是窗口化在生效
    expect(view.textContent).not.toContain(`row ${TOTAL - 1}`)

    m.fake.assertClean(); m.cleanup()
  })

  it('实时跟随追加 500 行：只走增量（不重建行模型），DOM 行数仍封顶且跟到最新', async () => {
    const m = await mountLogs()
    const followBtn = Array.from(m.host.querySelectorAll('button'))
      .find(b => b.textContent?.includes('实时跟随'))
    expect(followBtn, '找不到「实时跟随」按钮').toBeTruthy()

    followBtn!.click()
    await m.flush()
    // 开流会清空列表并重建一次（换数据源），这之后的新行不应再触发重建
    const afterOpen = spy.rebuilds
    expect(afterOpen).toBeGreaterThan(0)

    const es = FakeES.last
    expect(es, '实时跟随没有建立 SSE 连接').toBeTruthy()
    for (let i = 0; i < 500; i += 1) {
      es!.emit('log', { ts: 1_700_100_000 + i, level: 'info', text: `live ${i}` })
    }
    await m.flush()
    // scrollBottom() 是 100ms 的 trailing 节流，等它跑完再看最终 DOM
    await new Promise<void>((r) => setTimeout(r, 150))
    await m.flush()

    expect(spy.rebuilds).toBe(afterOpen)

    const view = viewOf(m.host)
    const rows = view.querySelectorAll('code')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(300)
    // 跟随窗口钉在尾部：最新一行必须在 DOM 里
    expect(view.textContent).toContain('live 499')

    m.fake.assertClean(); m.cleanup()
  })
})
