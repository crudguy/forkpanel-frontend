// @vitest-environment jsdom
/**
 * 服务日志（从 ServiceDetailView 抽离后单测）。
 *
 * 跑在 jsdom 里：滚底节流用 window.setTimeout，node 环境下 window 不存在
 * 会让正常路径静默掉进 catch（表现是 timed_out 被清成 false，很难查）。
 *
 * 重点钉住：换服务的序号守卫、断线重连上限、断线文案不被静态重载洗掉。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
  isUnsupported: vi.fn(() => false),
}))
vi.mock('@/api/endpoints', () => ({
  API: {
    services: {
      journal: (n: string) => `/services/${n}/journal`,
      // 真实签名带 lines，参数丢了会让「URL 带 200 行」这条断言失去意义
      journalStream: (n: string, lines?: number) =>
        `/services/${n}/stream${lines ? `?lines=${lines}` : ''}`,
    },
  },
}))

const { api, isUnsupported } = await import('@/api/client')
const {
  useServiceLogs, MAX_KEEP, SCROLL_THROTTLE_MS, followFailMessage,
} = await import('./useServiceLogs')
// 重连上限的唯一出处（SSE 生命周期统一到 useEventStream 后不再各自定义一份）
const { MAX_ES_RETRIES } = await import('./useEventStream')

class FakeES {
  static last: FakeES | null = null
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  listeners: Record<string, (ev: MessageEvent) => void> = {}
  closed = false
  url: string
  constructor(url: string) { this.url = url; FakeES.last = this }
  addEventListener(t: string, fn: (ev: MessageEvent) => void) { this.listeners[t] = fn }
  close() { this.closed = true }
  emit(line: string) { this.listeners.log?.({ data: JSON.stringify({ line }) } as MessageEvent) }
}
vi.stubGlobal('EventSource', FakeES)

function make(name: string | null = 'nginx') {
  return useServiceLogs({ serviceName: ref(name), unit: ref('nginx.service') })
}

function deferred() {
  let resolve!: (v: unknown) => void
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.get).mockResolvedValue({ lines: [], timed_out: false })
})

afterEach(() => { vi.useRealTimers() })

describe('纯函数：常量与文案', () => {
  it('重连上限与保留行数是有意义的正数', () => {
    expect(MAX_ES_RETRIES).toBeGreaterThan(0)
    expect(MAX_KEEP).toBeGreaterThan(0)
    expect(SCROLL_THROTTLE_MS).toBe(100)
  })

  it('断线文案写明次数与「退回静态」，用户不会以为还在实时', () => {
    const msg = followFailMessage(MAX_ES_RETRIES)
    expect(msg).toContain(String(MAX_ES_RETRIES))
    expect(msg).toContain('退回静态日志')
  })
})

describe('loadJournal：序号守卫与支持性', () => {
  it('正常读取：lines 与 timed_out 回填', async () => {
    vi.mocked(api.get).mockResolvedValue({ lines: ['a', 'b'], timed_out: true })
    const m = make()
    await m.loadJournal()
    expect(m.journal.value).toEqual(['a', 'b'])
    expect(m.jTimedOut.value).toBe(true)
    expect(m.jLoading.value).toBe(false)
  })

  it('换服务后旧响应不得覆盖新服务的日志', async () => {
    const slow = deferred()
    const serviceName = ref<string | null>('nginx')
    vi.mocked(api.get).mockImplementation((async () =>
      serviceName.value === 'nginx'
        ? slow.promise
        : { lines: ['new-service'], timed_out: false }) as never)
    const m = useServiceLogs({ serviceName, unit: ref('nginx.service') })
    const p1 = m.loadJournal()      // nginx：慢响应挂起
    serviceName.value = 'httpd'     // 切服务
    const p2 = m.loadJournal()      // httpd：立即返回
    await p2
    expect(m.journal.value).toEqual(['new-service'])
    slow.resolve({ lines: ['stale-nginx'], timed_out: false })
    await p1
    // nginx 的迟到响应必须被序号守卫丢弃
    expect(m.journal.value).toEqual(['new-service'])
  })

  it('不支持日志能力给专门文案（不是错误码）', async () => {
    vi.mocked(isUnsupported).mockReturnValue(true)
    vi.mocked(api.get).mockRejectedValue(new Error('501'))
    const m = make()
    await m.loadJournal()
    expect(m.jError.value).toBe('日志查看功能即将推出')
  })
})

describe('SSE 跟随：断线上限与行数裁剪', () => {
  it('toggleFollow 开→关，URL 带 unit 与 200 行', () => {
    const m = make()
    m.toggleFollow()
    expect(FakeES.last!.url).toContain('nginx.service')
    expect(FakeES.last!.url).toContain('lines=200')
    expect(m.follow.value).toBe(true)
    m.toggleFollow()
    expect(FakeES.last!.closed).toBe(true)
    expect(m.follow.value).toBe(false)
  })

  it('跟随进去先清空上次日志与「被砍断」标记', () => {
    const m = make()
    m.journal.value = ['old']
    m.jTimedOut.value = true
    m.toggleFollow()
    expect(m.journal.value).toEqual([])
    expect(m.jTimedOut.value).toBe(false)
  })

  it('超过 MAX_KEEP 行时丢最旧，保留最新', () => {
    const m = make()
    m.toggleFollow()
    const es = FakeES.last!
    for (let i = 0; i < MAX_KEEP + 10; i++) es.emit(`line-${i}`)
    expect(m.journal.value).toHaveLength(MAX_KEEP)
    expect(m.journal.value[0]).toBe('line-10')
    expect(m.journal.value[MAX_KEEP - 1]).toBe(`line-${MAX_KEEP + 9}`)
  })

  it('坏帧被忽略，不打断跟随', () => {
    const m = make()
    m.toggleFollow()
    const es = FakeES.last!
    es.listeners.log?.({ data: 'not json' } as MessageEvent)
    expect(m.journal.value).toEqual([])
  })

  it('onopen 重置重连计数（瞬时抖动不算连续失败）', () => {
    const m = make()
    m.toggleFollow()
    const es = FakeES.last!
    es.onerror?.()  // 1 次
    es.onopen?.()   // 归零
    for (let i = 0; i < MAX_ES_RETRIES; i++) es.onerror?.()
    expect(m.follow.value).toBe(true)
  })

  it('连续失败超过上限 → 关闭流、退回静态日志并给反馈', async () => {
    const m = make()
    m.toggleFollow()
    const es = FakeES.last!
    for (let i = 0; i <= MAX_ES_RETRIES; i++) es.onerror?.()
    expect(es.closed).toBe(true)
    expect(m.follow.value).toBe(false)
    expect(api.get).toHaveBeenCalled()
    // 静态日志重载完成后，断线原因仍须留在页面上（keepError）——
    // 否则用户只看到列表「不动了」，无从知道跟随已经断开
    await vi.waitFor(() => expect(m.jLoading.value).toBe(false))
    expect(m.jError.value).toContain('退回静态日志')
  })
})
