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
  {
    key: 'java', label: 'Java', default_port: 8081, runtime_pkg: null,
    default_exec: 'java -jar app.jar', typical: 'Spring Boot',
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

function routes(
  app: AppInfo,
  catalog: () => unknown = () => ({ runtimes: RUNTIMES }),
  scripts: { name: string; command: string }[] = [],
) {
  return {
    [API.apps.list()]: [app],
    [API.apps.scriptHints('').split('?')[0]]: { scripts },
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

  it('改监听端口同步命令里的端口，不会把命令改成与端口字段矛盾', async () => {
    const app = makeApp({
      runtime: 'python', runtime_label: 'Python',
      exec_start: 'gunicorn app:app -b 127.0.0.1:8000', port: 8000,
    })
    m = await mountView({ component: AppsView, routes: routes(app), perms: PERMS })
    const dlg = await openEdit()
    const port = dlg.querySelector<HTMLInputElement>('[data-f="port"] input')!
    setInput(port, '9000')
    await m.flush()
    expect(execInput(dlg).value).toBe('gunicorn app:app -b 127.0.0.1:9000')

    // 用户改过的命令（模块名/绑定地址都换了）也要跟着字段走：显式端口以字段为准，
    // 否则改完端口保存会被自己的端口一致性校验拦下，而命令是用户没动过的
    setInput(execInput(dlg), 'gunicorn my:app -b 0.0.0.0:8000')
    await m.flush()
    setInput(port, '9100')
    await m.flush()
    expect(execInput(dlg).value).toBe('gunicorn my:app -b 0.0.0.0:9100')
  })

  it('端口同步后的默认值仍算预填，切运行时照样换默认', async () => {
    const app = makeApp({
      runtime: 'python', runtime_label: 'Python',
      exec_start: 'gunicorn app:app -b 127.0.0.1:8000', port: 8000,
    })
    m = await mountView({ component: AppsView, routes: routes(app), perms: PERMS })
    const dlg = await openEdit()
    setInput(dlg.querySelector<HTMLInputElement>('[data-f="port"] input')!, '9000')
    await m.flush()
    expect(execInput(dlg).value).toBe('gunicorn app:app -b 127.0.0.1:9000')
    await setRuntime(dlg, 'node')
    expect(execInput(dlg).value).toBe('node server.js')
  })

  it('Node 工作目录的 npm scripts 可一键填入启动命令', async () => {
    m = await mountView({
      component: AppsView,
      routes: routes(makeApp(), () => ({ runtimes: RUNTIMES }), [
        { name: 'start', command: 'node dist/main.js' },
        { name: 'dev', command: 'vite' },
      ]),
      perms: PERMS,
    })
    const dlg = await openEdit()
    await m.flush()
    const chip = [...dlg.querySelectorAll<HTMLButtonElement>('.script-hints button')]
      .find(b => b.textContent?.trim() === 'start')
    expect(chip).toBeTruthy()
    chip!.click()
    await m.flush()
    expect(execInput(dlg).value).toBe('node dist/main.js')
  })

  it('手动把命令端口改成与监听端口不一致时提交前拦下，不发 PATCH', async () => {
    const app = makeApp({
      runtime: 'python', runtime_label: 'Python',
      exec_start: 'gunicorn app:app -b 127.0.0.1:8000', port: 8000,
    })
    m = await mountView({ component: AppsView, routes: routes(app), perms: PERMS })
    const dlg = await openEdit()
    // 端口字段保持 8000，只把命令里的端口手改成 9000 —— 这是用户唯一还能造出不一致的入口
    setInput(execInput(dlg), 'gunicorn app:app -b 127.0.0.1:9000')
    await m.flush()
    const saveBtn = [...dlg.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => b.textContent?.trim() === '保存')!
    saveBtn.click()
    await m.flush()
    expect(dlg.querySelector('.field-err')?.textContent).toContain('9000')
    expect(m.fake.count(API.apps.patch(app.id), 'PATCH')).toBe(0)
  })

  it('启动命令里写 KEY=value 时提交前拦下，指向环境变量字段', async () => {
    m = await mountView({
      component: AppsView,
      routes: routes(makeApp({ exec_start: 'node server.js' })),
      perms: PERMS,
    })
    const dlg = await openEdit()
    setInput(execInput(dlg), 'PORT=3000 node server.js')
    await m.flush()
    const saveBtn = [...dlg.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => b.textContent?.trim() === '保存')!
    saveBtn.click()
    await m.flush()
    expect(dlg.querySelector('.field-err')?.textContent).toContain('环境变量')
    expect(m.fake.count(API.apps.patch(1), 'PATCH')).toBe(0)
  })

  it('非 Node 运行时也会读取目录候选（如 jar）并填入', async () => {
    const app = makeApp({
      runtime: 'java', runtime_label: 'Java',
      exec_start: 'java -jar app.jar', port: 8081,
    })
    m = await mountView({
      component: AppsView,
      routes: routes(app, () => ({ runtimes: RUNTIMES }), [
        { name: 'app.jar', command: 'java -jar app.jar' },
      ]),
      perms: PERMS,
    })
    const dlg = await openEdit()
    await m.flush()
    const chip = [...dlg.querySelectorAll<HTMLButtonElement>('.script-hints button')]
      .find(b => b.textContent?.trim() === 'app.jar')
    expect(chip, 'Java 运行时应展示目录里的 jar 候选').toBeTruthy()
    chip!.click()
    await m.flush()
    expect(execInput(dlg).value).toBe('java -jar app.jar')
  })

  it('切运行时保留自定义命令时给出确认提示', async () => {
    m = await mountView({ component: AppsView, routes: routes(makeApp()), perms: PERMS })
    const dlg = await openCreate()
    setInput(execInput(dlg), '/opt/app/start.sh')
    await m.flush()
    await setRuntime(dlg, 'python')
    expect(execInput(dlg).value).toBe('/opt/app/start.sh')
    expect(dlg.querySelector('.fg-hint.is-warn')?.textContent).toContain('保留原有启动命令')
  })
})
