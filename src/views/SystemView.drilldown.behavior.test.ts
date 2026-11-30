// @vitest-environment jsdom
// 主机监控曲线 → 日志下钻：必须在真实 DOM 上点出 URL，不能只测纯函数。
import { describe, it, expect, vi } from 'vitest'
import SystemView from './SystemView.vue'
import { API } from '@/api/endpoints'
import { mountView, capsAllOk } from '@/test/mount'

const PERMS = ['system.view']
const NOW = Math.floor(Date.now() / 1000)

function sample(ts: number) {
  return {
    ts, cpu: 91, mem_used_kib: 4_000_000, mem_total_kib: 8_000_000,
    load1: 3.2, disk_used_bytes: 40_000_000_000, disk_total_bytes: 100_000_000_000,
    net_in_bps: 2_000_000, net_out_bps: 1_000_000,
  }
}

async function mountChart() {
  // jsdom 的 getBoundingClientRect 恒为 0 宽，onHover 会直接 return；
  // 给 SVG 一个确定的几何，才能真的走到 nearestIndex 与钉住逻辑。
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100,
    x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect)
  return mountView({
    component: SystemView,
    perms: PERMS,
    caps: capsAllOk(),
    routes: {
      [API.metrics.realtime()]: { interval_ms: 2000, samples: [sample(NOW - 30), sample(NOW)] },
      [API.metrics.history()]: { granularity: '1m', samples: [] },
    },
  })
}

describe('主机监控 · 曲线下钻日志', () => {
  it('悬停后点击曲线钉住该时刻，生成带 at 的日志深链；移开鼠标链接仍在', async () => {
    const m = await mountChart()
    const svg = m.host.querySelector('.chart svg')
    expect(svg, '实时曲线 SVG 没渲染').toBeTruthy()

    svg!.dispatchEvent(new MouseEvent('mousemove', { clientX: 50, bubbles: true }))
    await m.flush()
    svg!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    svg!.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }))
    await m.flush()

    const link = m.host.querySelector('.drill a') as HTMLAnchorElement | null
    expect(link, '点击后应出现下钻链接（且鼠标移开不消失）').toBeTruthy()
    expect(link!.getAttribute('href')).toContain('/logs?at=')
    const at = new URL(link!.href, 'http://localhost').searchParams.get('at')
    expect(at && Number(at)).toBeGreaterThan(0)
    // 钉住的是采样点时间戳，不是"现在"——否则点尖峰跳到的是错误时刻
    expect(Number(at)).toBeLessThanOrEqual(NOW)

    m.fake.assertClean(); m.cleanup()
    vi.restoreAllMocks()
  })

  it('没有悬停就点击不会凭空造出一个时间点', async () => {
    const m = await mountChart()
    const svg = m.host.querySelector('.chart svg')!
    svg.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await m.flush()
    expect(m.host.querySelector('.drill a')).toBeNull()

    m.fake.assertClean(); m.cleanup()
    vi.restoreAllMocks()
  })
})
