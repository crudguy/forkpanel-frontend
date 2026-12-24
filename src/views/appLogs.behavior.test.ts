// @vitest-environment jsdom
/**
 * 应用「日志」入口的真挂载行为测试。
 *
 * 判据落在 DOM 与实际请求上：
 * - 点日志按钮必须打开弹窗，并按单元的 journal 端点（200 行）读取；
 * - 未托管应用（单元已删除）的日志按钮必须置灰，点击不得产生请求。
 */
import { describe, it, expect, afterEach } from 'vitest'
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

function makeApp(id: number, name: string, enabled = true): AppInfo {
  return {
    id, name, runtime: 'node', runtime_label: 'Node.js', workdir: '/srv/' + name,
    exec_start: 'node server.js', run_user: 'root', env: [], port: 3000 + id,
    auto_restart: true, enabled, domains: [], created_at: 1,
    unit: `panel-app-${name}.service`, state: 'active',
  }
}

async function mountApps(apps: AppInfo[]) {
  m = await mountView({
    component: AppsView,
    perms: ['service.view', 'service.manage', 'system.view'],
    routes: {
      [API.apps.list()]: apps,
      [API.apps.catalog()]: { runtimes: [] },
      [API.system.users()]: [],
      [API.services.journal('panel-app-blog.service')]:
        { name: 'panel-app-blog.service', lines: ['boot line 1', 'boot line 2'], timed_out: false },
    },
  })
  return m
}

function row(name: string): HTMLTableRowElement {
  const hit = [...document.querySelectorAll<HTMLTableRowElement>('tbody tr')]
    .find((tr) => tr.querySelector('td')?.textContent?.trim() === name)
  if (!hit) throw new Error(`找不到应用行 ${name}（定位失效会静默空集通过）`)
  return hit
}

/** 操作列第 4 个按钮固定是「日志」（前三个依次 start / stop / restart）。 */
function logButton(name: string): HTMLButtonElement {
  const btn = row(name).querySelectorAll<HTMLButtonElement>('.col-actions button')[3]
  if (!btn) throw new Error(`应用 ${name} 没有日志按钮`)
  return btn
}

describe('应用日志入口', () => {
  it('点击日志打开弹窗，并按单元读取最近 200 行', async () => {
    const mm = await mountApps([makeApp(1, 'blog')])
    logButton('blog').click()
    await mm.flush()

    const modal = document.querySelector('.app-log-modal')
    expect(modal, '点日志后应弹出日志弹窗').toBeTruthy()
    expect(modal?.textContent).toContain('boot line 1')
    expect(modal?.textContent).toContain('boot line 2')

    const call = mm.fake.calls.find((c) => c.url.includes(API.services.journal('panel-app-blog.service')))
    expect(call?.url).toContain('lines=200')
  })

  it('未托管应用（单元已删除）日志按钮置灰，点击不发请求', async () => {
    const mm = await mountApps([makeApp(7, 'blog', false)])
    const btn = logButton('blog')
    expect(btn.disabled).toBe(true)
    expect(btn.title).toContain('先启用托管')
    btn.click()
    await mm.flush()
    expect(mm.fake.count(API.services.journal('panel-app-blog.service'))).toBe(0)
    expect(document.querySelector('.app-log-modal')).toBeFalsy()
  })
})
