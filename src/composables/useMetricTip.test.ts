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
import { nextTick, ref } from 'vue'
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
  net_in_bps: 1000, net_out_bps: 2000, public_ip: null,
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
    ov: ref(ov()), processSupported: () => true,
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
    expect(api.get).toHaveBeenCalledTimes(1)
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
    expect(m.tipProcs.value).toEqual([])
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

/**
 * 回归：浮层读数必须跟卡片同源、同帧。此前 showTip 把 card/detail 算成普通 ref
 * 快照，SSE 换 ov 后卡片重算而浮层不动，出现「卡片 2%、弹窗 1%」。
 * 判据直接读派生值的实际内容，不是扫源码文本。
 */
/** 复刻 useDashboardOverview.apply：SSE 增量合并后整体替换 ov ref。 */
function sse(data: { value: Overview | null }, patch: Partial<Overview>) {
  data.value = { ...(data.value ?? ov()), ...patch }
}

describe('悬停期间与卡片读数实时同步', () => {
  it('CPU 卡面 / 详情 / 状态随 SSE 更新，不停在首次 hover', async () => {
    const data = ref<Overview | null>(ov())
    const m = make({ ov: data })
    m.showTip(CPU, target({}))
    expect(m.tipCard.value?.value).toBe('42.0')
    expect(m.tipDetail.value?.rows[0].v).toBe('42.0 %')
    sse(data, { cpu_pct: 2 })
    await nextTick()
    expect(m.tipCard.value?.value).toBe('2.0')
    expect(m.tipCard.value?.sub2).toBe('剩余 98.0%')
    expect(m.tipDetail.value?.rows[0].v).toBe('2.0 %')
    sse(data, { cpu_pct: 96 })
    await nextTick()
    expect(m.tipCard.value?.value).toBe('96.0')
    expect(m.tipDetail.value?.status).toBe('危险')
    expect(m.tipDetail.value?.tone).toBe('danger')
    expect(m.tipVisible.value).toBe(true)
  })

  it('内存 / 网络卡同样随指标帧更新，切卡后跟随新卡', async () => {
    const data = ref<Overview | null>(ov())
    const m = make({ ov: data })
    m.showTip({ id: 'mem', label: '内存', value: '0' }, target({}))
    expect(m.tipCard.value?.value).toBe('25.0')
    expect(m.tipDetail.value?.rows[2].v).toBe('25.0 %')
    sse(data, { mem_used_kib: 2 * 1024 * 1024 })
    await nextTick()
    expect(m.tipCard.value?.value).toBe('50.0')
    expect(m.tipDetail.value?.rows[0].v).toBe('2.0 GiB')
    m.showTip(NET, target({}))
    expect(m.tipCard.value?.id).toBe('net')
    expect(m.tipDetail.value?.rows[0].v).toBe('1 Kbps')
    sse(data, { net_in_bps: 2_000_000 })
    await nextTick()
    expect(m.tipCard.value?.value).toBe('↓ 2.0 Mbps')
    expect(m.tipDetail.value?.rows[0].v).toBe('2.0 Mbps')
  })

  it('hideTip 后不保留旧卡 / 旧详情', () => {
    const m = make()
    m.showTip(CPU, target({}))
    m.hideTip()
    expect(m.tipCard.value).toBeNull()
    expect(m.tipDetail.value).toBeNull()
  })
})

describe('悬停期间 Top 5 进程按 TTL 跟随指标', () => {
  it('TTL 内复用缓存、过期后下一帧补拉一次，收起后停止', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      const data = ref<Overview | null>(ov())
      const m = make({ ov: data })
      m.showTip(CPU, target({ top: 400, bottom: 440 }))
      await nextTick(); await Promise.resolve(); await Promise.resolve()
      expect(api.get).toHaveBeenCalledTimes(1)
      sse(data, { cpu_pct: 20 })
      await nextTick(); await Promise.resolve()
      expect(api.get).toHaveBeenCalledTimes(1)
      now.mockReturnValue(6001)
      sse(data, { cpu_pct: 30 })
      await nextTick(); await Promise.resolve()
      expect(api.get).toHaveBeenCalledTimes(2)
      m.hideTip()
      now.mockReturnValue(12_000)
      sse(data, { cpu_pct: 40 })
      await nextTick(); await Promise.resolve()
      expect(api.get).toHaveBeenCalledTimes(2)
    } finally { now.mockRestore() }
  })

  it('后台刷新保持旧列表挂载：在途不切加载态，响应后就地替换', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    let resolveRefresh!: (v: unknown) => void
    try {
      vi.mocked(api.get)
        .mockResolvedValueOnce([{ pid: 1, ppid: 0, name: 'old', cpu_pct: 1, rss_kib: 1024, cmdline: '', user: null }] as never)
        .mockImplementationOnce(() => new Promise((r) => { resolveRefresh = r }))
      const data = ref<Overview | null>(ov())
      const m = make({ ov: data })
      m.showTip(CPU, target({ top: 400, bottom: 440 }))
      await nextTick(); await Promise.resolve(); await Promise.resolve()
      expect(m.tipProcs.value[0].name).toBe('old')
      expect(m.tipProcLoading.value).toBe(false)

      now.mockReturnValue(6001)
      sse(data, { cpu_pct: 20 })
      await nextTick()
      expect(api.get).toHaveBeenCalledTimes(2)
      // 刷新在途：旧列表仍在、不显示加载占位（浮层不会卸载重挂/跳高）
      expect(m.tipProcs.value[0].name).toBe('old')
      expect(m.tipProcLoading.value).toBe(false)

      resolveRefresh([{ pid: 2, ppid: 0, name: 'new', cpu_pct: 2, rss_kib: 2048, cmdline: '', user: null }])
      await nextTick(); await Promise.resolve(); await Promise.resolve()
      expect(m.tipProcs.value[0].name).toBe('new')
      expect(m.tipProcLoading.value).toBe(false)
    } finally { now.mockRestore() }
  })

  it('后台刷新失败时保留已有列表，不替换成错误文案', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      vi.mocked(api.get)
        .mockResolvedValueOnce([{ pid: 1, ppid: 0, name: 'old', cpu_pct: 1, rss_kib: 1024, cmdline: '', user: null }] as never)
        .mockRejectedValueOnce(new Error('boom'))
      const data = ref<Overview | null>(ov())
      const m = make({ ov: data })
      m.showTip(CPU, target({ top: 400, bottom: 440 }))
      await nextTick(); await Promise.resolve(); await Promise.resolve()
      now.mockReturnValue(6001)
      sse(data, { cpu_pct: 20 })
      await nextTick(); await Promise.resolve(); await Promise.resolve()
      expect(m.tipProcs.value[0].name).toBe('old')
      expect(m.tipProcErr.value).toBe('')
    } finally { now.mockRestore() }
  })
})
