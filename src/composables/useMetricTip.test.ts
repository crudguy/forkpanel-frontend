// @vitest-environment jsdom
/**
 * 指标卡 hover 浮层（从 DashboardView 抽出后单测）。
 *
 * 重点钉住三条静默故障边界：
 *  - 拖拽 / 布局弹窗打开时不弹浮层（否则和拖拽排序、弹窗焦点打架）；
 *  - 浮层按视口夹紧 / 上下翻转，绝不溢出屏幕；
 *  - 悬停切卡后在途响应不覆盖新卡（tipProcSort 归属判定）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import type { Overview } from './dashboardMetrics'
import type { MetricItem } from '@/components/MetricHeader.vue'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
  isUnsupported: vi.fn(() => false),
}))
vi.mock('@/api/endpoints', () => ({ API: { processes: { list: () => '/processes' } } }))

const { api, isUnsupported } = await import('@/api/client')
const { useMetricTip } = await import('./useMetricTip')

const ov = (): Overview => ({
  ts: 1, uptime_sec: 10, cpu_pct: 42, cpu_cores: 4,
  mem_used_kib: 1024 * 1024, mem_total_kib: 4 * 1024 * 1024,
  load1: 1, disks: 1, disk_used_bytes: 50 * 1024 ** 3, disk_total_bytes: 100 * 1024 ** 3,
  net_in_bps: 1000, net_out_bps: 2000, tier: 'standard', degraded: false, public_ip: null,
})
const CPU: MetricItem = { id: 'cpu', label: 'CPU', value: '42' }
const NET: MetricItem = { id: 'net', label: '网络', value: '1 Mbps' }

/** 造一个带可控 bounding rect 的靶元素 */
function target(rect: Partial<DOMRect>) {
  const el = {
    getBoundingClientRect: () => ({
      left: 100, top: 100, width: 100, height: 40,
      bottom: 140, right: 200, ...rect,
    } as DOMRect),
  } as HTMLElement
  return { currentTarget: el } as unknown as Event
}

function make(over: Partial<Parameters<typeof useMetricTip>[0]> = {}) {
  return useMetricTip({
    ov: ref(ov()), pollingMode: () => false, processSupported: () => true,
    blocked: () => false, ...over,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.get).mockResolvedValue([])
  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
})

afterEach(() => { vi.unstubAllGlobals() })

describe('showTip 门控', () => {
  it('拖拽 / 弹窗打开时完全不弹（blocked=true）', () => {
    const m = make({ blocked: () => true })
    m.showTip(CPU, target({}))
    expect(m.tipVisible.value).toBe(false)
    expect(m.tipDetail.value).toBeNull()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('数据未到（ov=null）时不弹空浮层', () => {
    const m = make({ ov: ref(null) })
    m.showTip(CPU, target({}))
    expect(m.tipVisible.value).toBe(false)
  })

  it('正常悬停弹层，hideTip 后复位 sort', () => {
    const m = make()
    m.showTip(CPU, target({}))
    expect(m.tipVisible.value).toBe(true)
    expect(m.tipDetail.value).not.toBeNull()
    expect(m.tipProcSort.value).toBe('cpu')
    m.hideTip()
    expect(m.tipVisible.value).toBe(false)
    expect(m.tipProcSort.value).toBeNull()
  })
})

describe('浮层定位：视口夹紧 + 上下翻转', () => {
  it('上方空间够时浮在卡片上方', () => {
    const m = make()
    m.showTip(NET, target({ top: 400, bottom: 440 }))
    expect(m.tipStyle.value.transform).toBe('translateY(calc(-100% - 10px))')
    expect(m.tipStyle.value.top).toBe('400px')
  })

  it('上方不足且下方充裕时翻到下方', () => {
    const m = make()
    m.showTip(NET, target({ top: 100, bottom: 140 }))
    expect(m.tipStyle.value.transform).toBe('translateY(10px)')
    expect(m.tipStyle.value.top).toBe('140px')
  })

  it('水平按视口夹紧：贴左边不从负数溢出', () => {
    const m = make()
    m.showTip(NET, target({ left: 0, top: 400, bottom: 440 }))
    const left = parseInt(m.tipStyle.value.left)
    expect(left).toBeGreaterThanOrEqual(8)
  })

  it('贴右边也不溢出', () => {
    const m = make()
    m.showTip(NET, target({ left: 1270, top: 400, bottom: 440 }))
    const left = parseInt(m.tipStyle.value.left)
    expect(left).toBeLessThanOrEqual(1280 - 250 - 8)
  })
})

describe('Top 进程：能力门 / 归属判定 / TTL 缓存', () => {
  it('不支持进程能力时不发请求、不造假数据', () => {
    const m = make({ processSupported: () => false })
    m.showTip(CPU, target({ top: 400, bottom: 440 }))
    expect(api.get).not.toHaveBeenCalled()
    expect(m.tipProcs.value).toEqual([])
  })

  it('非 CPU/内存卡（网络）不拉进程', () => {
    const m = make()
    m.showTip(NET, target({ top: 400, bottom: 440 }))
    expect(api.get).not.toHaveBeenCalled()
    expect(m.tipProcSort.value).toBeNull()
  })

  it('5s 内重复 hover 命中缓存，不重复打接口', async () => {
    vi.mocked(api.get).mockResolvedValue([{ pid: 1, name: 'nginx', cpu: 1.2, mem: 0.5 }] as never)
    const m = make()
    m.showTip(CPU, target({ top: 400, bottom: 440 }))
    await Promise.resolve(); await Promise.resolve()
    expect(api.get).toHaveBeenCalledTimes(1)
    m.hideTip()
    m.showTip(CPU, target({ top: 400, bottom: 440 }))
    await Promise.resolve(); await Promise.resolve()
    expect(api.get).toHaveBeenCalledTimes(1, 'TTL 内应命中缓存')
    expect(m.tipProcs.value).toHaveLength(1)
  })

  it('悬停切卡后旧响应不覆盖新卡（tipProcSort 归属判定）', async () => {
    let resolveCpu!: (v: unknown) => void
    vi.mocked(api.get).mockImplementationOnce(() => new Promise(r => { resolveCpu = r }))
    const m = make()
    m.showTip(CPU, target({ top: 400, bottom: 440 }))  // 发起 cpu 请求（未决）
    m.hideTip()
    m.showTip(NET, target({ top: 400, bottom: 440 }))  // 切到 net：sort=null
    resolveCpu([{ pid: 999, name: 'stale' }])
    await Promise.resolve(); await Promise.resolve()
    expect(m.tipProcs.value).toEqual([], 'cpu 的迟到响应不得写进 net 卡')
  })

  it('不支持的失败给出针对性文案', async () => {
    vi.mocked(isUnsupported).mockReturnValue(true)
    vi.mocked(api.get).mockRejectedValueOnce(new Error('501'))
    const m = make()
    m.showTip(CPU, target({ top: 400, bottom: 440 }))
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    expect(m.tipProcErr.value).toBe('当前环境不支持进程管理')
  })
})
