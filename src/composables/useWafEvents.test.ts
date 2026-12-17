/**
 * WAF 拦截事件状态（从 WafView 抽离）。
 *
 * 钉住三件页面上看不出、错了却会静默误导的事：无总数时末页靠「本页取满」判断；
 * 改筛选回第 1 页；未知规则标记原样透出。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { nextTick, ref } from 'vue'
import type { BlockEvent, Site } from '@/api/types'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))

const { api } = await import('@/api/client')
const { useWafEvents, evtStatusLabel, evtRuleLabel, EVT_DEFAULT_SIZE } = await import('./useWafEvents')
const { API } = await import('@/api/endpoints')

const sites = ref<Site[]>([
  { log_access: true } as Site,
  { log_access: false } as Site,
])
const evt = (id: number): BlockEvent => ({ id } as BlockEvent)

beforeEach(() => { vi.clearAllMocks() })

function lastQuery(): URLSearchParams {
  const url = vi.mocked(api.get).mock.calls.at(-1)![0] as string
  return new URL(url, 'http://x').searchParams
}

describe('loadEvents', () => {
  it('按站点/状态/分页拼查询串，并把结果写入列表', async () => {
    vi.mocked(api.get).mockResolvedValue([evt(1), evt(2)])
    const m = useWafEvents(sites)
    m.filters.value = { site: 'demo.com', status: '403' }
    m.page.value = 3
    m.size.value = 50
    await m.loadEvents()
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(vi.mocked(api.get).mock.calls[0][0]).toContain(API.waf.events.list())
    const q = lastQuery()
    expect(q.get('site')).toBe('demo.com')
    expect(q.get('status')).toBe('403')
    expect(q.get('limit')).toBe('50')
    expect(q.get('offset')).toBe('100')
    expect(m.events.value).toHaveLength(2)
  })

  it('无总数：本页取满 = 可能还有下一页；取不满 = 末页', async () => {
    vi.mocked(api.get).mockResolvedValue(Array.from({ length: EVT_DEFAULT_SIZE }, (_, i) => evt(i)))
    const m = useWafEvents(sites)
    await m.loadEvents()
    expect(m.hasMore.value).toBe(true)

    vi.mocked(api.get).mockResolvedValue([evt(1)])
    await m.loadEvents()
    expect(m.hasMore.value).toBe(false)
  })

  it('失败时错误可见，且不把上一页数据清空（避免界面突然空白）', async () => {
    vi.mocked(api.get).mockResolvedValueOnce([evt(1)])
    const m = useWafEvents(sites)
    await m.loadEvents()
    vi.mocked(api.get).mockRejectedValueOnce(new Error('boom'))
    await m.loadEvents()
    expect(m.error.value).toBe('boom')
    expect(m.events.value).toHaveLength(1)
    expect(m.loading.value).toBe(false)
  })
})

describe('分页与筛选', () => {
  it('改每页条数回第 1 页并重载；页码最小为 1', async () => {
    vi.mocked(api.get).mockResolvedValue([])
    const m = useWafEvents(sites)
    m.page.value = 4
    m.changeSize(20)
    expect(m.page.value).toBe(1)
    expect(m.size.value).toBe(20)
    m.gotoPage(-3)
    expect(m.page.value).toBe(1)
    await nextTick()
    expect(api.get).toHaveBeenCalled()
  })

  it('改筛选回第 1 页（否则换站点后停在第 3 页看到空屏）', async () => {
    vi.mocked(api.get).mockResolvedValue([])
    const m = useWafEvents(sites)
    m.page.value = 3
    m.filters.value.site = 'demo.com'
    await nextTick()
    expect(m.page.value).toBe(1)
  })

  it('提示只统计未开独立日志的站点', () => {
    const m = useWafEvents(sites)
    expect(m.sitesWithoutLog.value).toBe(1)
    expect(m.threatLogTip.value).toContain('1 个站点未开')
  })
})

describe('「全部」档位（逐页拉取）', () => {
  it('按 500/批拉取合并，末批取不满即停；limit 封顶 500 不被撑破', async () => {
    const { PAGE_SIZE_ALL } = await import('@/composables/useTableControls')
    const first = Array.from({ length: 500 }, (_, i) => evt(i))
    const second = [evt(501)]
    vi.mocked(api.get).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const m = useWafEvents(sites)
    m.size.value = PAGE_SIZE_ALL
    await m.loadEvents()
    expect(api.get).toHaveBeenCalledTimes(2)
    const qs = vi.mocked(api.get).mock.calls.map(
      (c) => new URL(c[0] as string, 'http://x').searchParams,
    )
    expect(qs[0].get('limit')).toBe('500')
    expect(qs[0].get('offset')).toBe('0')
    expect(qs[1].get('limit')).toBe('500')
    expect(qs[1].get('offset')).toBe('500')
    expect(m.events.value).toHaveLength(501)
    expect(m.hasMore.value).toBe(false)
    expect(m.allTruncated.value).toBe(false)
  })

  it('事件超过硬顶：只保留前 2000 条并标 truncated（不静默假全量）', async () => {
    const { PAGE_SIZE_ALL } = await import('@/composables/useTableControls')
    vi.mocked(api.get).mockResolvedValue(Array.from({ length: 500 }, (_, i) => evt(i)))
    const m = useWafEvents(sites)
    m.size.value = PAGE_SIZE_ALL
    await m.loadEvents()
    expect(api.get).toHaveBeenCalledTimes(4)
    expect(m.events.value).toHaveLength(2000)
    expect(m.allTruncated.value).toBe(true)
    expect(m.hasMore.value).toBe(false)
  })

  it('「全部」模式下忽略翻页调用（避免 MAX_SAFE_INTEGER 当 offset 发出去）', async () => {
    const { PAGE_SIZE_ALL } = await import('@/composables/useTableControls')
    vi.mocked(api.get).mockResolvedValue([evt(1)])
    const m = useWafEvents(sites)
    m.size.value = PAGE_SIZE_ALL
    await m.loadEvents()
    const n = vi.mocked(api.get).mock.calls.length
    m.gotoPage(3)
    await nextTick()
    expect(vi.mocked(api.get).mock.calls.length).toBe(n)
    expect(m.page.value).toBe(1)
  })
})

describe('标签映射', () => {
  it('状态码：已知码给中文，未知码原样返回', () => {
    expect(evtStatusLabel(403)).toBe('拦截')
    expect(evtStatusLabel(405)).toBe('方法拒绝')
    expect(evtStatusLabel(429)).toBe('限速')
    expect(evtStatusLabel(418)).toBe('418')
  })

  it('规则：空串=未归因，未知标记原样透出', () => {
    expect(evtRuleLabel('')).toBe('未归因')
    expect(evtRuleLabel('waf_sqli')).toBe('SQL 注入')
    expect(evtRuleLabel('waf_new_rule')).toBe('waf_new_rule')
  })
})

describe('WafView 接线', () => {
  const SRC = readFileSync(new URL('../views/WafView.vue', import.meta.url), 'utf8')

  it('事件/告警状态走 composable，视图不再自己拼分页查询', () => {
    expect(SRC).toContain('useWafEvents(sites)')
    expect(SRC).toContain('useWafAlert()')
    // 反向：查询串拼装若回流到视图，说明出现了第二份分页实现
    expect(SRC).not.toMatch(/URLSearchParams/)
    expect(SRC).not.toMatch(/alertCfg = ref\(/)
  })
})
