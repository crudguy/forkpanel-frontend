// @vitest-environment jsdom
/**
 * 应用启停/重启按钮的真挂载行为测试。
 *
 * 判据落在 DOM 的 `disabled` 与实际 POST 次数上，不读源码文本：
 * 运行中还点得到「启动」、已停止还点得到「停止/重启」都必须转红。
 * 状态值用后端实际下发的 systemd 小写枚举，不用 Docker 的 `running`。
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

function makeApp(id: number, name: string, state: string | null, enabled = true): AppInfo {
  return {
    id, name, runtime: 'node', runtime_label: 'Node.js', workdir: '/srv/' + name,
    exec_start: 'node server.js', run_user: 'root', env: [], port: 3000 + id,
    auto_restart: true, enabled, domains: [], created_at: 1,
    unit: `panel-app-${name}.service`, state,
  }
}

const APPS: AppInfo[] = [
  makeApp(1, 'a-active', 'active'),
  makeApp(2, 'b-inactive', 'inactive'),
  makeApp(3, 'c-failed', 'failed'),
  makeApp(4, 'd-activating', 'activating'),
  makeApp(5, 'e-unknown', 'unknown'),
  makeApp(6, 'f-null', null),
  makeApp(7, 'g-unmanaged', 'active', false),
]

async function mountApps() {
  m = await mountView({
    component: AppsView,
    perms: ['service.view', 'service.manage', 'system.view'],
    routes: {
      [API.apps.list()]: APPS,
      [API.apps.catalog()]: { runtimes: [] },
      [API.system.users()]: [],
      [API.apps.act(1)]: {},
      [API.apps.act(2)]: {},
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

/** col-actions 的前三个按钮依次是 start / stop / restart。 */
function actions(name: string): HTMLButtonElement[] {
  const btns = [...row(name).querySelectorAll<HTMLButtonElement>('.col-actions button')].slice(0, 3)
  if (btns.length !== 3) throw new Error(`应用 ${name} 的操作按钮数=${btns.length}，应为 3`)
  return btns
}

describe('应用启停/重启按钮状态', () => {
  it('运行中只可启动按钮置灰，停止/重启可用', async () => {
    const mm = await mountApps()
    expect(actions('a-active').map((b) => b.disabled)).toEqual([true, false, false])
    expect(actions('a-active')[0].title).toContain('已在运行')
    expect(row('a-active').querySelector('.badge')?.textContent?.trim()).toBe('运行中')
    // 真点一次置灰按钮：不能产生请求（disabled 属性本身也必须由浏览器拦住）
    actions('a-active')[0].click()
    await mm.flush()
    expect(mm.fake.count(API.apps.act(1), 'POST')).toBe(0)
  })

  it('已停止 / 失败只保留启动，状态徽章按 systemd 值显示', async () => {
    await mountApps()
    expect(actions('b-inactive').map((b) => b.disabled)).toEqual([false, true, true])
    expect(actions('c-failed').map((b) => b.disabled)).toEqual([false, true, true])
    expect(row('b-inactive').querySelector('.badge')?.textContent?.trim()).toBe('已停止')
    expect(row('c-failed').querySelector('.badge')?.textContent?.trim()).toBe('失败')
  })

  it('启动中（activating）可点停止中断；探测失败不猜状态、不锁死用户', async () => {
    await mountApps()
    expect(actions('d-activating').map((b) => b.disabled)).toEqual([true, false, true])
    expect(actions('d-activating')[1].title).toContain('中断启动')
    expect(actions('e-unknown').map((b) => b.disabled)).toEqual([false, false, false])
    expect(actions('f-null').map((b) => b.disabled)).toEqual([false, false, false])
    expect(row('e-unknown').querySelector('.badge')?.textContent?.trim()).toBe('状态未知')
  })

  it('未托管应用三个动作全锁；已停止应用的启动真能走到 act 接口', async () => {
    const mm = await mountApps()
    expect(actions('g-unmanaged').map((b) => b.disabled)).toEqual([true, true, true])
    actions('b-inactive')[0].click()
    await mm.flush()
    expect(mm.fake.count(API.apps.act(2), 'POST')).toBe(1)
    expect(mm.fake.lastBody(API.apps.act(2), 'POST')).toEqual({ act: 'start' })
  })

  it('启动请求在途时停止可用，点击会再发 act=stop 中断', async () => {
    let releaseStart!: () => void
    const startGate = new Promise<void>((r) => { releaseStart = r })
    let actCalls = 0
    const mm = await mountView({
      component: AppsView,
      perms: ['service.view', 'service.manage', 'system.view'],
      routes: {
        [API.apps.list()]: [makeApp(2, 'b-inactive', 'inactive')],
        [API.apps.catalog()]: { runtimes: [] },
        [API.system.users()]: [],
        [API.apps.act(2)]: async () => {
          actCalls++
          if (actCalls === 1) await startGate
          return {}
        },
      },
    })
    m = mm
    expect(actions('b-inactive').map((b) => b.disabled)).toEqual([false, true, true])
    actions('b-inactive')[0].click()
    await mm.flush()
    expect(actions('b-inactive').map((b) => b.disabled)).toEqual([true, false, true])
    expect(actions('b-inactive')[1].title).toContain('中断')
    actions('b-inactive')[1].click()
    await mm.flush()
    expect(mm.fake.count(API.apps.act(2), 'POST')).toBe(2)
    expect(mm.fake.lastBody(API.apps.act(2), 'POST')).toEqual({ act: 'stop' })
    releaseStart()
    await mm.flush()
  })
})
