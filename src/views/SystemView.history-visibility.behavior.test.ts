// @vitest-environment jsdom
// 历史趋势仅高档位可见：nano 档不落盘，整块不渲染、也不发无效请求。
// 判据必须落在真实 DOM 与真实请求数上，不能只测 computed 字符串。
import { describe, it, expect } from 'vitest'
import SystemView from './SystemView.vue'
import { API } from '@/api/endpoints'
import { mountView, capsAllOk } from '@/test/mount'

const PERMS = ['system.view']

const NOW = Math.floor(Date.now() / 1000)
function sample(ts: number) {
  return {
    ts, cpu: 41, mem_used_kib: 2_000_000, mem_total_kib: 8_000_000,
    load1: 1.2, disk_used_bytes: 20_000_000_000, disk_total_bytes: 100_000_000_000,
    net_in_bps: 1_000_000, net_out_bps: 500_000,
  }
}
function routes() {
  return {
    // 必须有真实采样点，实时曲线才渲染——否则「实时曲线没被连带隐藏」这条判据
    // 在两侧都看不见，会变成恒绿（夹具不真实 ⇒ 负向根本不转红）
    [API.metrics.realtime()]: {
      interval_ms: 2000, cpu_cores: 2, samples: [sample(NOW - 30), sample(NOW)],
    },
    [API.metrics.history()]: { granularity: '1m', samples: [] },
  }
}

describe('主机监控 · 历史趋势按档位可见', () => {
  it('nano 档：历史趋势整块不渲染，也不发 history 请求', async () => {
    const m = await mountView({
      component: SystemView, perms: PERMS, caps: capsAllOk(), tier: 'nano', routes: routes(),
    })
    expect(m.host.querySelector('.gran'), 'nano 档不应渲染 1m/1h 粒度切换').toBeNull()
    expect(m.host.textContent, 'nano 档不应出现「历史趋势」标题或不可用文案').not.toContain('历史趋势')
    expect(m.host.textContent).not.toContain('nano 档位不提供历史曲线')
    expect(m.host.querySelector('.chart svg'), '实时曲线不应被连带隐藏').toBeTruthy()
    // 只隐藏 UI 不够：nano 档还必须在数据层短路，避免每 30s 打一次注定无数据的请求
    expect(m.fake.count(API.metrics.history(), 'GET'), 'nano 档不应请求 history').toBe(0)
    m.fake.assertClean(); m.cleanup()
  })

  it('standard 档：历史趋势整块正常渲染并发起 history 请求', async () => {
    const m = await mountView({
      component: SystemView, perms: PERMS, caps: capsAllOk(), tier: 'standard', routes: routes(),
    })
    expect(m.host.querySelector('.gran'), 'standard 档应渲染 1m/1h 粒度切换').toBeTruthy()
    expect(m.host.textContent).toContain('历史趋势')
    expect(m.fake.count(API.metrics.history(), 'GET')).toBeGreaterThan(0)
    m.fake.assertClean(); m.cleanup()
  })
})
