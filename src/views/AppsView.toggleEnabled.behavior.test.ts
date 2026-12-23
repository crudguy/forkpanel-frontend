// @vitest-environment jsdom
/**
 * 应用「托管开关」的真挂载行为测试（P2-1）。
 *
 * 判据走行内 switch + PATCH 下发体 + 失败回滚，不读源码字符串：
 * ① 关掉「已托管」应用的开关 → PATCH {enabled:false}，刷新后该应用变「未托管」；
 * ② 失败回滚：patch 路由回 500 → 开关自动回滚到真实状态（loaded enabled=true），
 *    且不发第二次 patch。
 * 负向对照：若失败后不回滚 / 前端凭本地乐观值猜状态，判据会红。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import type { AppInfo } from '@/api/types'
import { mountView, type Mounted } from '@/test/mount'
import { fakeError, type FakeRoute } from '@/test/apiFake'
import AppsView from '@/views/AppsView.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

function makeApp(id: number, name: string, state: string | null, enabled: boolean): AppInfo {
  return {
    id, name, runtime: 'node', runtime_label: 'Node.js', workdir: '/srv/' + name,
    exec_start: 'node server.js', run_user: 'root', env: [], port: 3000 + id,
    auto_restart: true, enabled, domains: [], created_at: 1,
    unit: `panel-app-${name}.service`, state,
  }
}

function row(name: string): HTMLTableRowElement {
  const hit = [...document.querySelectorAll<HTMLTableRowElement>('tbody tr')]
    .find((tr) => tr.querySelector('td')?.textContent?.trim() === name)
  if (!hit) throw new Error(`找不到应用行 ${name}（定位失效会静默空集通过）`)
  return hit
}

function switchInput(name: string): HTMLInputElement {
  const inp = row(name).querySelector<HTMLInputElement>('.switch input[type="checkbox"]')
  if (!inp) throw new Error(`应用 ${name} 找不到托管开关（定位失效会静默空集通过）`)
  return inp
}

async function mountAppRoutes(apps: AppInfo[], patchRoute: FakeRoute) {
  m = await mountView({
    component: AppsView,
    perms: ['service.view', 'service.manage', 'system.view'],
    routes: {
      [API.apps.list()]: apps,
      [API.apps.catalog()]: { runtimes: [] },
      [API.system.users()]: [],
      [API.packages.list()]: { packages: [] },
      [API.apps.patch(1)]: patchRoute,
      [API.apps.patch(2)]: {},
    },
  })
  return m
}

describe('应用 · 托管开关（P2-1）', () => {
  it('关掉已托管应用 → PATCH {enabled:false}，刷新后变未托管', async () => {
    await mountAppRoutes(
      [makeApp(1, 'a-on', 'active', true)],
      (ctx: { body: unknown }) => ({ enabled: (ctx.body as { enabled: boolean }).enabled }),
    )
    expect(switchInput('a-on').checked).toBe(true)
    switchInput('a-on').click()
    await m!.flush()

    expect(m!.fake.lastBody(API.apps.patch(1), 'PATCH')).toEqual({ enabled: false })
    // 刷新后列表里 a-on 变 enabled=false → 开关回弹为未勾选
    expect(switchInput('a-on').checked).toBe(false)
  })

  it('PATCH 失败（500）→ 开关自动回滚到真实状态，不靠前端猜', async () => {
    const app = makeApp(1, 'a-on', 'active', true)
    await mountAppRoutes([app], fakeError(500, 599, '托管失败'))
    switchInput('a-on').click()
    await m!.flush()

    expect(m!.fake.count(API.apps.patch(1), 'PATCH')).toBe(1)
    // 回滚：列表仍 enabled=true → 开关复选为勾选
    expect(switchInput('a-on').checked, '失败后须回滚到后端真实状态').toBe(true)
  })
})
