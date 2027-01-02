// @vitest-environment jsdom
/**
 * 编辑应用弹窗「环境变量」录入框占位符成对的真挂载行为测试。
 *
 * 判据走真实 DOM 的 placeholder 属性，不读源码字符串：
 * 键 / 值两框必须同为中文成对（「键」「值」），此前「KEY」+「值」中英混搭；
 * 点「添加」新增行同样成对。
 */
import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { API } from '@/api/endpoints'
import type { AppInfo } from '@/api/types'
import { mountView, type Mounted } from '@/test/mount'
import AppsView from '@/views/AppsView.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {}
})

const APP: AppInfo = {
  id: 1, name: 'web-api', runtime: 'node', runtime_label: 'Node.js',
  workdir: '/srv/web', exec_start: 'node server.js', run_user: 'root',
  env: [['PORT', '3000']], port: 3000, auto_restart: true, enabled: true,
  domains: ['api.example.com'], created_at: 1, unit: 'web-api.service', state: 'active',
}

const ROUTES = {
  [API.apps.list()]: [APP],
  [API.apps.scriptHints('').split('?')[0]]: { scripts: [] },
  [API.apps.catalog()]: { runtimes: [] },
  [API.system.users()]: [],
}
const PERMS = ['service.manage', 'site.manage', 'system.view']

function envRowPlaceholders(modal: HTMLElement): string[] {
  const rows = [...modal.querySelectorAll<HTMLElement>('.env-row')]
  if (!rows.length) throw new Error('环境变量区没有渲染任何行（定位失效会静默空集通过）')
  return rows.map((r) => [...r.querySelectorAll<HTMLInputElement>('input')]
    .map((i) => i.getAttribute('placeholder') ?? '').join(' / '))
}

describe('应用弹窗 · 环境变量占位符成对', () => {
  it('编辑弹窗键/值两框同为中文「键」「值」，新增行同样成对', async () => {
    m = await mountView({ component: AppsView, routes: ROUTES, perms: PERMS })
    const edit = document.querySelector<HTMLButtonElement>('button[title="编辑"]')
    if (!edit) throw new Error('找不到编辑按钮')
    edit.click()
    await m.flush()

    const modal = document.querySelector<HTMLElement>('.app-modal')
    if (!modal) throw new Error('编辑应用弹窗没渲染')
    expect(envRowPlaceholders(modal)).toEqual(['键 / 值'])

    const add = [...modal.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('添加'))
    if (!add) throw new Error('找不到「添加」按钮')
    add.click()
    await m.flush()
    expect(envRowPlaceholders(modal)).toEqual(['键 / 值', '键 / 值'])
  })
})
