/**
 * 概览指标卡的纯口径（从 DashboardView 抽出后单测）。
 *
 * 重点钉住三个踩过的坑：
 *  - 负载按 `load1/核数` 占比上色，不能写死绝对数（2 核与 16 核含义不同）；
 *  - 告警不能读后端从不返回的 `ov.alerts`（那样区块恒为空），须本地按指标生成；
 *  - 浮层阈值文案与卡片色调共用 TONE_* 常量，不能各写一套。
 */
import { describe, it, expect } from 'vitest'
import {
  fmtNet, fmtMem, cpuTextOf, memPctOf, diskPctOf, coresOf,
  loadPctOf, loadToneOf, overviewCards, cardDetailFor, alertsOf, hotOf,
  type Overview,
} from './dashboardMetrics'
import { TONE_HOT_PCT, TONE_DANGER_PCT } from './metricTone'

function ov(over: Partial<Overview> = {}): Overview {
  return {
    ts: 0, uptime_sec: 0, cpu_pct: 0, cpu_cores: 4,
    mem_used_kib: 0, mem_total_kib: 1024 * 1024,
    load1: 0, disks: 1, disk_used_bytes: 0, disk_total_bytes: 100 * 1024 ** 3,
    net_in_bps: 0, net_out_bps: 0, tier: 'standard', degraded: false, public_ip: null,
    ...over,
  }
}

describe('格式化', () => {
  it('网络速率 ≥1Mbps 走 Mbps、否则 Kbps', () => {
    expect(fmtNet(1_500_000)).toBe('1.5 Mbps')
    expect(fmtNet(500_000)).toBe('500 Kbps')
    expect(fmtNet(undefined)).toBe('0 Kbps')
  })

  it('内存用 IEC 整数分档，与 fmtKib 的小数口径不同', () => {
    expect(fmtMem(512 * 1024)).toBe('512 MiB')
    expect(fmtMem(2 * 1024 * 1024)).toBe('2.0 GiB')
  })
})

describe('占比口径', () => {
  it('内存/磁盘占比在总量为 0 时安全回 0，不产生 NaN', () => {
    expect(memPctOf(null)).toBe(0)
    expect(memPctOf(ov({ mem_total_kib: 0 }))).toBe(0)
    expect(diskPctOf(ov({ disk_total_bytes: 0 }))).toBe(0)
    // 默认总量 1 GiB；用 0.025 GiB（=25 MiB）应得 2.4%
    expect(memPctOf(ov({ mem_used_kib: 25 * 1024 }))).toBeCloseTo(2.4, 1)
  })

  it('负载占比按核数算：同样 load1=3，2 核过载、16 核很闲', () => {
    const hot = ov({ cpu_cores: 2, load1: 3 })
    const cool = ov({ cpu_cores: 16, load1: 3 })
    expect(loadPctOf(hot)).toBeCloseTo(150)
    expect(loadPctOf(cool)).toBeCloseTo(18.75, 2)
    expect(loadToneOf(hot)).toBe('danger')
    expect(loadToneOf(cool)).toBe('load')
  })

  it('核数缺失时不除零：负载保持绝对值口径', () => {
    expect(coresOf(null)).toBe(0)
    expect(loadPctOf(ov({ cpu_cores: 0, load1: 9 }))).toBe(0)
  })
})

describe('指标卡', () => {
  it('卡片集合固定 5 张：CPU/内存/磁盘/负载/网络', () => {
    expect(overviewCards(null).map(c => c.id)).toEqual(['cpu', 'mem', 'disk', 'load', 'net'])
  })

  it('无核数时负载卡退化为绝对值展示（1m 均值），不显示占比环', () => {
    const cards = overviewCards(ov({ cpu_cores: 0, load1: 1.5 }))
    const load = cards.find(c => c.id === 'load')!
    expect(load.value).toBe('1.50')
    expect(load.unit).toBe('1m')
    expect(load.progress).toBeUndefined()
    expect(load.shape).toBeUndefined()
  })

  it('cpu 卡副行是剩余百分比，数值与 tone 同源', () => {
    const cards = overviewCards(ov({ cpu_pct: 90 }))
    const cpu = cards.find(c => c.id === 'cpu')!
    expect(cpu.sub2).toBe('剩余 10.0%')
    expect(cpu.tone).toBe('danger')
    expect(cpu.progress).toBe(90)
  })
})

describe('悬浮详情', () => {
  it('数据未到返回 null，不弹浮层', () => {
    expect(cardDetailFor(null, 'cpu')).toBeNull()
    expect(cardDetailFor(ov(), 'unknown')).toBeNull()
  })

  it('负载浮层刻度与卡片同阈值：按核数百分比写文案，不写死绝对数', () => {
    const detail = cardDetailFor(ov({ cpu_cores: 4, load1: 2.6 }), 'load')!
    const hotRow = detail.rows.find(r => r.k.includes('偏高'))!
    const dangerRow = detail.rows.find(r => r.k.includes('危险'))!
    expect(hotRow.k).toContain(`${TONE_HOT_PCT}%`)
    expect(hotRow.v).toBe('≥ 2.4')
    expect(dangerRow.k).toContain(`${TONE_DANGER_PCT}%`)
    expect(dangerRow.v).toBe('≥ 3.4')
    // load1=2.6 / 4 核 = 65%，落在 hot 区间，状态须与卡片上色一致
    expect(detail.tone).toBe('hot')
    expect(detail.status).toBe('偏高')
  })

  it('轮询模式改写「刷新方式」文案（SSE / 轮询）', () => {
    const sse = cardDetailFor(ov(), 'net')!.rows.find(r => r.k === '刷新方式')!
    const poll = cardDetailFor(ov(), 'net', true)!.rows.find(r => r.k === '刷新方式')!
    expect(sse.v).toBe('SSE 实时推送')
    expect(poll.v).toBe('每 10s 轮询')
  })
})

describe('告警与救火捷径', () => {
  it('从本地指标生成告警，不依赖后端从不返回的 ov.alerts', () => {
    expect(alertsOf(20, 20)).toEqual([])
    expect(alertsOf(86, 91).map(a => a.level)).toEqual(['warn', 'warn'])
    expect(alertsOf(96, 96).map(a => a.level)).toEqual(['danger', 'danger'])
    expect(alertsOf(86, 96).map(a => a.level)).toEqual(['warn', 'danger'])
  })

  it('hotOf 与告警阈值一致：任一冲高就亮救火捷径', () => {
    expect(hotOf(84, 89)).toBe(false)
    expect(hotOf(85, 0)).toBe(true)
    expect(hotOf(0, 90)).toBe(true)
    for (const [cpu, mem] of [[86, 20], [20, 92], [96, 96]]) {
      expect(hotOf(cpu, mem)).toBe(alertsOf(cpu, mem).length > 0)
    }
  })
})
