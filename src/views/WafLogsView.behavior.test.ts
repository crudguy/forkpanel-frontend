// @vitest-environment jsdom
/**
 * 日志中心「WAF 日志」Tab 行为。
 *
 * 判据落在真实请求上：打开即拉站点清单与拦截事件；筛选按钮把站点条件下推到
 * `?site=`；事件行必须把规则标记翻译成中文（未知标记原样透出）。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { mountView, type Mounted } from '@/test/mount'
import WafLogsView from './WafLogsView.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

const SITE = {
  id: 1, name: 'demo', domains: ['demo.example.com'], root: '/var/www/demo',
  kind: 'static', enabled: true, log_access: false,
}

const EVENTS = [
  {
    id: 1, site: 'demo', ts: 1_700_000_000, remote_addr: '203.0.113.9',
    method: 'GET', uri: '/index.php?id=1%20or%201=1', status: 403,
    referer: '', user_agent: 'sqlmap/1.7', rule: 'waf_sqli',
  },
]

describe('日志中心 · WAF 日志', () => {
  it('打开即拉站点与事件，并把规则标记翻译成中文', async () => {
    m = await mountView({
      component: WafLogsView,
      perms: ['site.view'],
      routes: {
        [API.sites.list()]: [SITE],
        [API.waf.events.list()]: EVENTS,
      },
    })

    expect(m.fake.count(API.waf.events.list())).toBeGreaterThan(0)
    expect(m.host.textContent).toContain('WAF 威胁日志')
    expect(m.host.textContent).toContain('demo')
    expect(m.host.textContent).toContain('SQL 注入')
    expect(m.host.textContent).toContain('203.0.113.9')

    m.fake.assertClean(); m.cleanup(); m = null
  })

  it('筛选按钮把站点条件下推到查询串', async () => {
    m = await mountView({
      component: WafLogsView,
      perms: ['site.view'],
      routes: {
        [API.sites.list()]: [SITE],
        [API.waf.events.list()]: EVENTS,
      },
    })

    const siteSel = m.host.querySelector<HTMLSelectElement>('select[aria-label="按站点筛选"]')
    expect(siteSel, '找不到站点筛选').toBeTruthy()
    siteSel!.value = 'demo'
    siteSel!.dispatchEvent(new Event('change'))

    const filterBtn = [...m.host.querySelectorAll('button')]
      .find(b => b.textContent?.trim() === '筛选')
    expect(filterBtn, '找不到筛选按钮').toBeTruthy()
    filterBtn!.click()
    await m.flush()

    const urls = m.fake.calls.map(c => c.url)
    expect(urls.some(u => u.includes('site=demo')), `筛选条件未下推：${urls.join('\n')}`).toBe(true)

    m.fake.assertClean(); m.cleanup(); m = null
  })
})
