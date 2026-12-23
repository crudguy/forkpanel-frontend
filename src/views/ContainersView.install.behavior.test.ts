// @vitest-environment jsdom
/**
 * 容器页「能力位不可达诊断分支 + 安装 Docker 高危 confirm_token」真挂载行为测试（P2-1）。
 *
 * 判据走 DOM 分支互斥 + 安装下发体，不读源码字符串：
 * ① CAP.CONTAINER_MANAGE supported=false 且 reason='binary_missing' → 渲染「安装 Docker」按钮，
 *    且 6 个 Tab **不**出现（`v-if="!supported"` 走诊断分支）；
 * ② 点「安装 Docker」→ 二次确认词「安装 Docker」→ 确认 → lastBody 含 confirm_token='安装 Docker'；
 * ③ supported=true 时诊断分支不渲染、TabBar 出现。
 * 负向对照：confirm_token 写成其它值 / 诊断与 Tab 同时渲染，判据会红。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { CAP, type Capability } from '@/api/types'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import type { FakeRoute } from '@/test/apiFake'
import ContainersView from '@/views/ContainersView.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

function diagCaps(over: Record<string, Capability>) {
  const caps = capsAllOk(over)
  caps[CAP.CONTAINER_MANAGE] = { supported: false, backend: null, reason: 'binary_missing' }
  return caps
}

async function mountContainers(caps: ReturnType<typeof capsAllOk>) {
  const routes: Record<string, FakeRoute> = {
    [API.containers.install()]: () => ({ task_id: '42', package: 'docker-ce' }),
    [API.tasks.get(42)]: { state: 'succeeded' },
  }
  m = await mountView({
    component: ContainersView,
    perms: ['container.view', 'container.manage', 'system.manage', 'service.manage', 'task.view'],
    caps,
    routes,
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

describe('容器页 · 能力位诊断分支与安装 confirm_token（P2-1）', () => {
  it('binary_missing：渲染安装按钮，且 6 Tab 不出现；点安装 → 二次确认 → 下发 confirm_token', async () => {
    const mm = await mountContainers(diagCaps({}))
    const d = diag()
    expect(d.textContent).toContain('本机未安装 Docker')
    expect(d.querySelector('.tabs-slot'), '诊断分支不该渲染 TabBar').toBeNull()

    buttonByText(d, '安装 Docker').click()
    await mm.flush()
    // 二次确认词输入 + 确认
    const confirmWord = document.body.querySelector<HTMLInputElement>('input[placeholder="安装 Docker"]')
    expect(confirmWord, '确认弹窗应有确认词输入').toBeTruthy()
    confirmWord!.value = '安装 Docker'
    confirmWord!.dispatchEvent(new Event('input', { bubbles: true }))
    await mm.flush() // ConfirmDialog 的 :disabled="!ok" 依赖 typed，重渲染后才解锁
    // ConfirmDialog 危险操作确认按钮文案是「确认执行」
    buttonByText(document.body, '确认执行').click()
    await mm.flush()

    expect(mm.fake.count(API.containers.install(), 'POST')).toBe(1)
    expect(mm.fake.lastBody(API.containers.install(), 'POST'))
      .toEqual({ confirm_token: '安装 Docker' })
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
