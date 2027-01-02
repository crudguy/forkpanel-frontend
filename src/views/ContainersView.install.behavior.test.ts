// @vitest-environment jsdom
/**
 * 容器页「能力位不可达诊断分支 + 一键安装 Docker」真挂载行为测试（P2-1）。
 *
 * 判据走 DOM 分支互斥 + 安装下发体，不读源码字符串：
 * ① CAP.CONTAINER_MANAGE supported=false 且 reason='binary_missing' → 渲染「安装 Docker」按钮，
 *    且 6 个 Tab **不**出现（`v-if="!supported"` 走诊断分支）；
 * ② 点「安装 Docker」→ **直接执行**（不再弹二次确认弹窗）→ lastBody 含 confirm_token='安装 Docker'；
 * ③ 安装任务完成（SSE finished=ok）→ 自动刷新能力位 → supported=true → 诊断分支消失、
 *    TabBar 出现（安装完直接展示容器管理页，无需用户再点加组/重启/刷新）；
 * ④ supported=true 时诊断分支不渲染、TabBar 出现。
 * 负向对照：confirm_token 写成其它值 / 诊断与 Tab 同时渲染 / 安装完成不刷新能力位，判据会红。
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { API } from '@/api/endpoints'
import { CAP, type Capability } from '@/api/types'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import type { FakeRoute } from '@/test/apiFake'
import ContainersView from '@/views/ContainersView.vue'

let m: Mounted | null = null
afterEach(() => {
  if (m) {
    const f = m.fake
    m.cleanup()
    m = null
    f.assertClean()
  }
  vi.unstubAllGlobals()
})

const PLATFORM = { os: 'linux', arch: 'x86_64', init: 'systemd', distro: 'debian:13', kernel: '6.1' }

function diagCaps(over: Record<string, Capability>) {
  const caps = capsAllOk(over)
  caps[CAP.CONTAINER_MANAGE] = { supported: false, backend: null, reason: 'binary_missing' }
  return caps
}

/** 假 EventSource：记录实例并允许测试派发任务事件（jsdom 无原生 EventSource）。 */
class FakeEventSource {
  static last: FakeEventSource | null = null
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  private listeners: Record<string, ((ev: MessageEvent) => void)[]> = {}
  constructor(public url: string) { FakeEventSource.last = this }
  addEventListener(name: string, fn: (ev: MessageEvent) => void) {
    (this.listeners[name] ??= []).push(fn)
  }
  close() { this.closed = true }
  emit(name: string, data: unknown) {
    for (const fn of this.listeners[name] ?? []) fn({ data: JSON.stringify(data) } as MessageEvent)
  }
}

async function mountContainers(
  caps: ReturnType<typeof capsAllOk>,
  routes: Record<string, FakeRoute> = {},
) {
  m = await mountView({
    component: ContainersView,
    perms: ['container.view', 'container.manage', 'system.manage', 'service.manage', 'task.view'],
    caps,
    routes: {
      [API.containers.install()]: () => ({ task_id: '42', package: 'docker.io' }),
      ...routes,
    },
  })
  return m
}

function diag(): HTMLElement {
  const d = document.querySelector<HTMLElement>('.diag')
  if (!d) throw new Error('诊断分支未渲染（定位失效会静默空集通过）')
  return d
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const hit = [...root.querySelectorAll<HTMLButtonElement>('button')]
    .find((b) => b.textContent?.trim() === text)
  if (!hit) throw new Error(`找不到按钮「${text}」（定位失效会静默空集通过）`)
  return hit
}

describe('容器页 · 能力位诊断分支与一键安装 Docker（P2-1）', () => {
  it('binary_missing：点「安装 Docker」直接执行（无确认弹窗）并携带后端确认词', async () => {
    const mm = await mountContainers(diagCaps({}))
    const d = diag()
    expect(d.textContent).toContain('本机未安装 Docker')
    expect(d.querySelector('.tabs-slot'), '诊断分支不该渲染 TabBar').toBeNull()

    buttonByText(d, '安装 Docker').click()
    await mm.flush()

    expect(document.body.querySelector('input[placeholder="安装 Docker"]'), '不应再弹二次确认弹窗').toBeNull()
    expect(mm.fake.count(API.containers.install(), 'POST')).toBe(1)
    expect(mm.fake.lastBody(API.containers.install(), 'POST'))
      .toEqual({ confirm_token: '安装 Docker' })
  })

  it('安装完成：自动刷新能力位并直接展示容器管理页（TabBar）', async () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    const mm = await mountContainers(diagCaps({}), {
      [API.system.capabilities()]: {
        platform: PLATFORM,
        features: capsAllOk(),
        limits: { terminal_max_sessions: 4 },
      },
      [API.containers.list()]: [],
      [API.containers.images()]: [],
      [API.containers.stats()]: [],
      [API.containers.networks()]: [],
      [API.containers.volumes()]: [],
      [API.containers.stacks()]: [],
      [API.containers.composeProjects()]: [],
    })
    buttonByText(diag(), '安装 Docker').click()
    await mm.flush()

    const es = FakeEventSource.last
    expect(es, '安装提交后应建立任务事件流').toBeTruthy()
    es!.emit('finished', { id: 42, state: 'ok' })
    await mm.flush()
    await mm.flush()

    expect(mm.fake.count(API.system.capabilities())).toBe(1)
    expect(document.querySelector('.diag'), '能力位恢复后诊断分支应消失').toBeNull()
    expect(document.querySelector('.tabs-slot'), '应直接展示容器管理页').toBeTruthy()
  })

  it('supported=true：诊断分支不渲染，TabBar 出现（互斥）', async () => {
    // supported 态下默认 Tab（containers）会挂 ContainersTab → 需登记其端点
    m = await mountView({
      component: ContainersView,
      perms: ['container.view', 'container.manage', 'system.manage', 'service.manage', 'task.view'],
      caps: capsAllOk(),
      routes: {
        [API.containers.list()]: [],
        [API.containers.images()]: [],
        [API.containers.stats()]: [],
        [API.containers.networks()]: [],
        [API.containers.volumes()]: [],
        [API.containers.stacks()]: [],
        [API.containers.composeProjects()]: [],
      },
    })
    await m.flush()
    expect(document.querySelector('.diag'), '支持态不应出现诊断卡').toBeNull()
    expect(document.querySelector('.tabs-slot'), '支持态应渲染 TabBar').toBeTruthy()
  })
})
