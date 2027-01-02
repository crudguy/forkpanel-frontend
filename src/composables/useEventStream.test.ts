// @vitest-environment jsdom
/**
 * SSE 生命周期统一实现（useEventStream）。
 *
 * 重点钉住三条**断了会静默走偏**的路径：
 *   · 重连计数必须按「连续失败」算——onopen 不清零，瞬时抖动攒够次数就会误停流；
 *   · 连续失败超限必须关流并回调 onGiveUp（否则 UI 停在上一次状态，永远不置灰）；
 *   · 卸载必须关流——不关就是一条后端订阅泄漏，前端没有任何可见症状。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import { useEventStream, MAX_ES_RETRIES } from './useEventStream'

class FakeES {
  static last: FakeES | null = null
  static instances: FakeES[] = []
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  listeners: Record<string, (ev: MessageEvent) => void> = {}
  closed = false
  url: string
  constructor(url: string) {
    this.url = url
    FakeES.last = this
    FakeES.instances.push(this)
  }
  addEventListener(t: string, fn: (ev: MessageEvent) => void) { this.listeners[t] = fn }
  close() { this.closed = true }
  emit(t: string, data: unknown) {
    // 真实 EventSource 关掉后不再派发：伪件也必须守同一条语义，
    // 否则"关流后还收事件"这种缺陷会被伪件自己掩盖掉。
    if (this.closed) return
    this.listeners[t]?.({ data: typeof data === 'string' ? data : JSON.stringify(data) } as MessageEvent)
  }
}
vi.stubGlobal('EventSource', FakeES)

beforeEach(() => {
  FakeES.last = null
  FakeES.instances = []
})

describe('useEventStream · 建流与事件派发', () => {
  it('open 按求值后的地址建流，命名事件按名落到处理函数', () => {
    const got: unknown[] = []
    const s = useEventStream({
      url: () => '/events/tasks',
      events: { progress: (ev) => got.push(JSON.parse(ev.data)) },
    })
    expect(s.open()).toBe(true)
    expect(FakeES.last!.url).toBe('/events/tasks')
    FakeES.last!.emit('progress', { id: 7, percent: 40 })
    expect(got).toEqual([{ id: 7, percent: 40 }])
  })

  it('地址求值发生在 open 时：来源变化后重开拿到新地址', () => {
    let src = 'a'
    const s = useEventStream({ url: () => `/logs/${src}/stream` })
    s.open()
    expect(FakeES.last!.url).toBe('/logs/a/stream')
    src = 'b'
    s.open()
    expect(FakeES.last!.url).toBe('/logs/b/stream')
  })

  it('url 返回空时不建流（当前没有可连的来源）', () => {
    const s = useEventStream({ url: () => '' })
    expect(s.open()).toBe(false)
    expect(FakeES.instances).toHaveLength(0)
  })

  it('close 关流；再次 open 是新实例（旧的不被复用）', () => {
    const s = useEventStream({ url: () => '/x' })
    s.open()
    const first = FakeES.last!
    s.close()
    expect(first.closed).toBe(true)
    s.open()
    expect(FakeES.instances).toHaveLength(2)
    expect(first.closed).toBe(true)
  })

  it('reuse：已连上时复用同一实例，不重开也不多一条订阅', () => {
    const s = useEventStream({ url: () => '/events/tasks', reuse: true })
    s.open()
    s.open()
    expect(FakeES.instances).toHaveLength(1)
    expect(FakeES.last!.closed).toBe(false)
  })
})

describe('useEventStream · 重连与放弃', () => {
  it('onopen 清零连续失败计数（瞬时抖动不算连续失败）', () => {
    const seen: number[] = []
    const s = useEventStream({ url: () => '/x', onError: (n) => seen.push(n) })
    s.open()
    const es = FakeES.last!
    es.onerror?.()
    es.onerror?.()
    es.onopen?.()
    es.onerror?.()
    expect(seen).toEqual([1, 2, 1])
    expect(es.closed).toBe(false)
  })

  it('连续失败超过上限：关流并回调 onGiveUp（带上限次数）', () => {
    const giveUp = vi.fn()
    const s = useEventStream({ url: () => '/x', onGiveUp: giveUp })
    s.open()
    const es = FakeES.last!
    for (let i = 0; i < MAX_ES_RETRIES; i++) es.onerror?.()
    expect(giveUp).not.toHaveBeenCalled()
    expect(es.closed).toBe(false)

    es.onerror?.()
    expect(es.closed).toBe(true)
    expect(giveUp).toHaveBeenCalledWith(MAX_ES_RETRIES)
  })

  it('放弃后事件不再派发；重新 open 会新建流并重新计数', () => {
    const got: unknown[] = []
    const s = useEventStream({
      url: () => '/x', events: { log: (ev) => got.push(ev.data) },
    })
    s.open()
    const first = FakeES.last!
    for (let i = 0; i <= MAX_ES_RETRIES; i++) first.onerror?.()
    first.emit('log', 'stale')
    expect(got).toEqual([])

    s.open()
    const second = FakeES.last!
    expect(second).not.toBe(first)
    second.emit('log', 'fresh')
    expect(got).toEqual(['fresh'])
  })
})

describe('useEventStream · 卸载清理', () => {
  it('组件卸载时自动关流（切页/切签后不留后端订阅）', () => {
    const Comp = defineComponent({
      setup() {
        const s = useEventStream({ url: () => '/x' })
        s.open()
        return () => h('div')
      },
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp(Comp)
    app.mount(host)
    const es = FakeES.last!
    expect(es.closed).toBe(false)
    app.unmount()
    host.remove()
    expect(es.closed).toBe(true)
  })
})
