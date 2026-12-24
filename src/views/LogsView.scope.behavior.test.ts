// @vitest-environment jsdom
/**
 * 统一日志页的类别过滤（scope）行为。
 *
 * 判据落在**实际请求的端点**上，而不是模板里有没有某个字符串：
 * - 应用/网站 Tab 只能读取本类别的来源，不能顺带把系统日志也拉一遍；
 * - 文件源（站点访问/错误）没有时间戳，时间筛选必须真的置灰（kind 取值与后端一致）。
 */
import { describe, it, expect } from 'vitest'
import LogsView from './LogsView.vue'
import { API } from '@/api/endpoints'
import { mountView } from '@/test/mount'

const PERMS = ['log.view']
const SRC = {
  sources: [
    { id: 'system', label: 'System', kind: 'system' },
    { id: 'panel', label: 'Panel', kind: 'panel' },
    { id: 'panel-app-blog.service', label: '应用 blog · 日志', kind: 'service' },
    { id: 'site:demo/access', label: '站点 demo · 访问日志', kind: 'site_access' },
    { id: 'site:demo/error', label: '站点 demo · 错误日志', kind: 'site_error' },
  ],
}

const readOf = (m: { fake: { calls: { url: string }[] } }, id: string) =>
  m.fake.calls.filter(c => c.url === API.logs.read(id) || c.url.startsWith(API.logs.read(id) + '?'))

describe('日志页 · 类别（scope）', () => {
  it('默认只列系统/面板来源，不读取应用与站点日志', async () => {
    const m = await mountView({
      component: LogsView,
      perms: PERMS,
      routes: {
        [API.logs.sources()]: SRC,
        [API.logs.read('system')]: { lines: [{ ts: 1, level: 'info', text: 'sys line' }], capped: false },
      },
    })

    const opts = [...m.host.querySelectorAll('select')][0]?.querySelectorAll('option') ?? []
    expect(opts.length).toBe(2)
    expect(readOf(m, 'system').length).toBeGreaterThan(0)
    expect(readOf(m, 'panel-app-blog.service')).toEqual([])
    expect(readOf(m, 'site:demo/access')).toEqual([])

    m.fake.assertClean(); m.cleanup()
  })

  it('应用 Tab 读取应用单元，且不触碰系统日志', async () => {
    const m = await mountView({
      component: LogsView,
      props: { scope: 'apps' },
      perms: PERMS,
      routes: {
        [API.logs.sources()]: SRC,
        [API.logs.read('panel-app-blog.service')]:
          { lines: [{ ts: 2, level: 'info', text: 'app started' }], capped: false },
      },
    })

    expect(readOf(m, 'panel-app-blog.service').length).toBeGreaterThan(0)
    expect(readOf(m, 'system')).toEqual([])
    expect(m.host.textContent).toContain('app started')
    // 站点错误日志同属「网站」类别，不能出现在应用 Tab
    expect([...m.host.querySelectorAll('option')].map(o => o.textContent)).not.toContain('站点 demo · 访问日志')

    m.fake.assertClean(); m.cleanup()
  })

  it('网站 Tab 列出访问/错误日志，且时间筛选因文件源无时间戳而置灰', async () => {
    const m = await mountView({
      component: LogsView,
      props: { scope: 'sites' },
      perms: PERMS,
      routes: {
        [API.logs.sources()]: SRC,
        [API.logs.read('site:demo/access')]: { lines: [{ ts: null, level: null, text: 'GET / 200' }], capped: false },
      },
    })

    expect(readOf(m, 'site:demo/access').length).toBeGreaterThan(0)
    expect(readOf(m, 'system')).toEqual([])
    const since = [...m.host.querySelectorAll<HTMLSelectElement>('select')]
      .find(s => (s.getAttribute('title') ?? '').includes('时间筛选'))
    expect(since, '找不到时间筛选控件').toBeTruthy()
    expect(since!.disabled, '文件源无时间戳，时间筛选必须禁用').toBe(true)

    m.fake.assertClean(); m.cleanup()
  })

  it('类别内没有来源时给出类别化空状态，不发读取请求', async () => {
    const m = await mountView({
      component: LogsView,
      props: { scope: 'apps' },
      perms: PERMS,
      routes: { [API.logs.sources()]: { sources: [{ id: 'system', label: 'System', kind: 'system' }] } },
    })

    expect(m.host.textContent).toContain('暂无应用日志源')
    expect(m.fake.calls.map(c => c.url)).toEqual([API.logs.sources()])
    // 来源下拉不能塌成只剩箭头：没有可选项时给禁用的占位文案，保持控件宽度与可读性
    const sel = m.host.querySelector<HTMLSelectElement>('select')
    expect(sel?.disabled).toBe(true)
    expect(sel?.selectedOptions[0]?.textContent?.trim()).toBe('暂无可选来源')

    m.fake.assertClean(); m.cleanup()
  })

  // 三个 Tab 共用同一个查看器：切换来源后的读取行为必须逐字一致，
  // 不能因为 scope 不同就走不同分支（此前只有默认类别被测试覆盖）。
  const MULTI = {
    sources: [
      { id: 'system', label: 'System', kind: 'system' },
      { id: 'panel', label: 'Panel', kind: 'panel' },
      { id: 'panel-app-a.service', label: '应用 a · 日志', kind: 'service' },
      { id: 'panel-app-b.service', label: '应用 b · 日志', kind: 'service' },
      { id: 'site:demo/access', label: '站点 demo · 访问日志', kind: 'site_access' },
      { id: 'site:demo/error', label: '站点 demo · 错误日志', kind: 'site_error' },
    ],
  }
  it.each([
    ['system', 'system', 'panel'],
    ['apps', 'panel-app-a.service', 'panel-app-b.service'],
    ['sites', 'site:demo/access', 'site:demo/error'],
  ] as const)('%s Tab 切换来源后按新来源读取', async (scope, first, second) => {
    const m = await mountView({
      component: LogsView,
      props: { scope },
      perms: PERMS,
      routes: {
        [API.logs.sources()]: MULTI,
        [API.logs.read(first)]: { lines: [{ ts: 1, level: 'info', text: `${scope} first` }], capped: false },
        [API.logs.read(second)]: { lines: [{ ts: 1, level: 'info', text: `${scope} second` }], capped: false },
      },
    })

    const sel = m.host.querySelector<HTMLSelectElement>('select')
    expect(sel, '找不到来源下拉').toBeTruthy()
    expect(sel!.options[sel!.selectedIndex]?.value, '默认应选中该类别第一个来源').toBe(first)
    expect(readOf(m, first).length).toBeGreaterThan(0)

    sel!.value = second
    sel!.dispatchEvent(new Event('change'))
    await m.flush()

    expect(readOf(m, second).length).toBeGreaterThan(0)
    expect(m.host.textContent).toContain(`${scope} second`)

    m.fake.assertClean(); m.cleanup()
  })
})
