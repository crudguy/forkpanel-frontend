/**
 * 概览拉取与派生读数（从 DashboardView 抽出后单测）。
 *
 * 重点钉住两个静默故障：
 *  - SSE 是 overview 的字段子集，必须合并而非整体替换，否则 disk/net 被冲成 0；
 *  - 任何拉取失败都要落到可见的错误态，不能永久停在骨架。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'

vi.mock('@/api/client', () => ({ api: { get: vi.fn() }, errorText: vi.fn((e: unknown) => String(e)) }))
vi.mock('@/api/endpoints', () => ({
  API: {
    system: { overview: () => '/system/overview' },
    metrics: { realtime: () => '/metrics/realtime' },
  },
}))

const { api } = await import('@/api/client')
const { errorText } = await import('@/api/client')
const { useDashboardOverview } = await import('./useDashboardOverview')
const { TONE_DANGER_PCT, TONE_HOT_PCT } = await import('./metricTone')

type OV = Parameters<ReturnType<typeof useDashboardOverview>['apply']>[0]
const base = (): OV => ({
  ts: 1, uptime_sec: 10, cpu_pct: 20, cpu_cores: 4,
  mem_used_kib: 1024 * 1024, mem_total_kib: 4 * 1024 * 1024,
  load1: 1, disks: 1, disk_used_bytes: 50 * 1024 ** 3, disk_total_bytes: 100 * 1024 ** 3,
  net_in_bps: 1000, net_out_bps: 2000, tier: 'standard', degraded: false, public_ip: null,
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(errorText).mockImplementation((e: unknown) => `H:${String(e)}`)
})

describe('apply：SSE 字段子集必须合并', () => {
  it('部分字段推送不覆盖未带的 disk/net/degraded（否则页面显示 0）', () => {
    const m = useDashboardOverview()
    m.apply(base())
    expect(m.ov.value!.net_in_bps).toBe(1000)
    expect(m.ov.value!.disk_total_bytes).toBe(100 * 1024 ** 3)

    m.apply({ cpu_pct: 88, load1: 3.4, ts: 2 })
    expect(m.ov.value!.cpu_pct).toBe(88)
    expect(m.ov.value!.load1).toBe(3.4)
    expect(m.ov.value!.ts).toBe(2)
    expect(m.ov.value!.net_in_bps).toBe(1000, 'SSE 不带 net，不得被冲成 undefined/0')
    expect(m.ov.value!.disk_total_bytes).toBe(100 * 1024 ** 3)
    expect(m.ov.value!.degraded).toBe(false)
  })

  it('首条推送（ov 尚为 null）也能建立完整对象', () => {
    const m = useDashboardOverview()
    m.apply({ cpu_pct: 55 })
    expect(m.ov.value!.cpu_pct).toBe(55)
    expect(m.cpu.value).toBe('55.0')
  })

  it('派生读数随 apply 联动：占比 / 色调 / 卡片 / 告警', () => {
    const m = useDashboardOverview()
    m.apply(base())
    expect(m.memPct.value).toBeCloseTo(25)
    expect(m.cores.value).toBe(4)
    expect(m.hasCores.value).toBe(true)
    expect(m.ovCards.value).toHaveLength(5)
    expect(m.hot.value).toBe(false)
    expect(m.alerts.value).toEqual([])

    m.apply({ cpu_pct: 96, mem_used_kib: 3.9 * 1024 * 1024 })
    expect(m.hot.value).toBe(true)
    expect(m.alerts.value.some(a => a.level === 'danger')).toBe(true)
    expect(m.loadTone.value).toBeDefined()
    void TONE_HOT_PCT; void TONE_DANGER_PCT
  })

  it('无核数时 hasCores 为 false，负载卡走绝对值口径', () => {
    const m = useDashboardOverview()
    m.apply({ ...base(), cpu_cores: 0 })
    expect(m.hasCores.value).toBe(false)
    expect(m.loadPct.value).toBe(0)
  })
})

describe('poll：首屏 CPU 对齐 + 错误态', () => {
  it('以实时环形缓冲末样本覆盖 CPU（同 ts 下两个监控页读数一致）', async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === '/system/overview') return { ...base(), cpu_pct: 51.14 }
      if (url.includes('/metrics/realtime')) return { samples: [{ cpu: 10 }, { cpu: 54.41 }] }
      throw new Error(`unexpected url ${url}`)
    })
    const m = useDashboardOverview()
    await m.poll()
    expect(m.ov.value!.cpu_pct).toBe(54.41)
    expect(m.cpu.value).toBe('54.4')
    expect(m.ovError.value).toBe('')
  })

  it('实时接口失败不影响 overview 落地（catch 返回 null）', async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === '/system/overview') return base()
      throw new Error('realtime down')
    })
    const m = useDashboardOverview()
    await m.poll()
    expect(m.ov.value!.cpu_pct).toBe(20, 'overview 本体仍须落地')
    expect(m.ovError.value).toBe('')
  })

  it('overview 拉取失败给出可重试的错误文案，不清空已展示数据', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('network down'))
    const m = useDashboardOverview()
    m.apply(base())
    await m.poll()
    expect(m.ovError.value).toBe('H:Error: network down')
    expect(m.ov.value!.cpu_pct).toBe(20, '拉取失败不应把已有读数抹成空')
  })
})

// ref 仅用于确认 composable 依赖的响应式类型可注入（避免测试自身类型漂移）
void ref
