// @vitest-environment jsdom
/**
 * 应用弹窗「启动命令」预填的真挂载行为测试。
 *
 * 纯函数只证明映射写得对；这里在真实 DOM 上开弹窗、改输入、切运行时、点保存，
 * 验证「默认值只作初始内容」「用户改过的不被覆盖」「空值 / 未知运行时不炸」。
 */
import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { API } from '@/api/endpoints'
import type { AppInfo, AppRuntimeInfo } from '@/api/types'
import { mountView, type Mounted } from '@/test/mount'
import { fakeError } from '@/test/apiFake'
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

const RUNTIMES: AppRuntimeInfo[] = [
  {
    key: 'node', label: 'Node.js', default_port: 3000, runtime_pkg: null,
    default_exec: 'node server.js', typical: 'Express', purpose: '', choose_when: '', build_hint: '',
  },
  {
    key: 'python', label: 'Python', default_port: 8000, runtime_pkg: null,
    default_exec: 'gunicorn app:app -b 127.0.0.1:8000', typical: 'Django',
    purpose: '', choose_when: '', build_hint: '',
  },
]

function makeApp(overrides: Partial<AppInfo> = {}): AppInfo {
  return {
    id: 1, name: 'web-api', runtime: 'node', runtime_label: 'Node.js',
    workdir: '/srv/web', exec_start: '', run_user: 'root', env: [], port: 3000,
    auto_restart: true, enabled: true, domains: ['api.example.com'],
    created_at: 1, unit: 'web-api.service', state: 'active', ...overrides,
  }
}

function routes(app: AppInfo, catalog: () => unknown = () => ({ runtimes: RUNTIMES })) {
  return {
    [API.apps.list()]: [app],
    [API.apps.catalog()]: catalog,
    [API.system.users()]: [],
    [API.apps.patch(app.id)]: {},
  }
}
const PERMS = ['service.manage', 'site.manage', 'system.view']

function modal(): HTMLElement {
  const el = document.querySelector<HTMLElement>('.app-modal')
  if (!el) throw new Error('弹窗没渲染（定位失效会静默空集通过）')
  return el
}
function execInput(root: HTMLElement = modal()): HTMLInputElement {
  const el = root.querySelector<HTMLInputElement>('[data-f="exec_start"] input')
  if (!el) throw new Error('找不到启动命令输入框')
  return el
}
function setInput(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('jsdom 缺少 HTMLInputElement.value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
async function setRuntime(root: HTMLElement, key: string) {
  const sel = root.querySelector<HTMLSelectElement>('[data-f="runtime"] select')
  if (!sel) throw new Error('找不到运行时下拉')
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  if (!setter) throw new Error('jsdom 缺少 HTMLSelectElement.value setter')
  setter.call(sel, key)
  sel.dispatchEvent(new Event('change', { bubbles: true }))
  await m!.flush()
}
async function openCreate() {
  const btn = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(b => b.textContent?.includes('新建应用'))
  if (!btn) throw new Error('找不到新建应用按钮')
  btn.click()
  await m!.flush()
  return modal()
}
async function openEdit() {
  const btn = document.querySelector<HTMLButtonElement>('button[title="编辑"]')
  if (!btn) throw new Error('找不到编辑按钮')
  btn.click()
  await m!.flush()
  return modal()
}

describe('应用弹窗启动命令预填', () => {
  it('编辑态库里命令为空时按运行时补默认，不空手让用户填', async () => {
    m = await mountView({ component: AppsView, routes: routes(makeApp()), perms: PERMS })
    const dlg = await openEdit()
    expect(execInput(dlg).value).toBe('node server.js')
  })

  it('目录刷新失败也不清空已下发的运行时与默认命令', async () => {
    let calls = 0
    m = await mountView({
      component: AppsView,
      routes: routes(makeApp(), () => {
        calls++
        return calls === 1 ? { runtimes: RUNTIMES } : fakeError(500, 80001, '目录刷新失败')
      }),
      perms: PERMS,
    })
    const dlg = await openEdit()
    expect(calls).toBe(2)
    expect(execInput(dlg).value).toBe('node server.js')
  })

  it('编辑态已有自定义命令原样展示，不被默认值盖掉', async () => {
    m = await mountView({
      component: AppsView,
      routes: routes(makeApp({ exec_start: 'node dist/main.js --port 3001' })),
      perms: PERMS,
    })
    const dlg = await openEdit()
    expect(execInput(dlg).value).toBe('node dist/main.js --port 3001')
  })

  it('用户改过预填值后切运行时，自定义命令保留', async () => {
    m = await mountView({ component: AppsView, routes: routes(makeApp()), perms: PERMS })
    const dlg = await openCreate()
    expect(execInput(dlg).value).toBe('node server.js') // 先确认预填生效
    setInput(execInput(dlg), '/opt/blog/start.sh')
    await m.flush()
    await setRuntime(dlg, 'python')
    expect(execInput(dlg).value).toBe('/opt/blog/start.sh')
  })

  it('未改动时切运行时换成新默认值；空值也会补新默认值', async () => {
    m = await mountView({
      component: AppsView,
      routes: routes(makeApp({ exec_start: 'python main.py' })),
      perms: PERMS,
    })
    const dlg = await openCreate()
    expect(execInput(dlg).value).toBe('node server.js')
    await setRuntime(dlg, 'python')
    expect(execInput(dlg).value).toBe('gunicorn app:app -b 127.0.0.1:8000')
    setInput(execInput(dlg), '')
    await m.flush()
    await setRuntime(dlg, 'node')
    expect(execInput(dlg).value).toBe('node server.js')
  })

  it('目录晚于弹窗返回时补齐运行时与默认命令', async () => {
    let calls = 0
    m = await mountView({
      component: AppsView,
      routes: routes(makeApp(), () => {
        calls++
        return { runtimes: calls === 1 ? [] : RUNTIMES }
      }),
      perms: PERMS,
    })
    const dlg = await openCreate()
    expect(calls).toBe(2) // 首次打开时目录确实还没到，不能让下面变成恒真
    expect(dlg.querySelector<HTMLSelectElement>('[data-f="runtime"] select')!.value).toBe('node')
    expect(execInput(dlg).value).toBe('node server.js')
  })

  it('未知运行时不炸：已有命令保留，空值留空由校验拦下', async () => {
    const unknown = makeApp({ runtime: 'cobol', runtime_label: '未知', exec_start: '' })
    m = await mountView({ component: AppsView, routes: routes(unknown), perms: PERMS })
    const dlg = await openEdit()
    expect(execInput(dlg).value).toBe('')

    const saveBtn = [...dlg.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => b.textContent?.trim() === '保存')!
    saveBtn.click()
    await m.flush()
    expect(dlg.querySelector('.field-err')?.textContent).toContain('启动命令不能为空')
    expect(m.fake.count(API.apps.patch(unknown.id), 'PATCH')).toBe(0)
  })

  it('保存自定义命令时按用户输入提交，不被默认值改写', async () => {
    m = await mountView({
      component: AppsView,
      routes: routes(makeApp({ exec_start: 'node dist/main.js' })),
      perms: PERMS,
    })
    const dlg = await openEdit()
    setInput(execInput(dlg), '/srv/web/run.sh --port 3000')
    await m.flush()
    const saveBtn = [...dlg.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => b.textContent?.trim() === '保存')!
    saveBtn.click()
    await m.flush()
    expect(m.fake.lastBody(API.apps.patch(1), 'PATCH')).toMatchObject({
      exec_start: '/srv/web/run.sh --port 3000',
    })
  })
})
