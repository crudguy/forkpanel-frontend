// @vitest-environment jsdom
/**
 * Compose Tab「缺 Compose 插件」提示与一键补装行为测试。
 *
 * ① compose 接口 501 detail.reason=compose_unavailable → 渲染可行动提示
 *    「未安装 Docker Compose 插件（需 docker-compose-plugin）」与安装按钮，
 *    不是只剩一条笼统的「当前环境未接入该能力」；
 * ② 点按钮 → POST /containers/install 带 confirm_token='安装 Docker'；
 * ③ 无 container.manage 权限（canManage=false）→ 不渲染安装按钮、给出降级说明。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { fakeError } from '@/test/apiFake'
import { mountView, type Mounted } from '@/test/mount'
import ComposeTab from '@/components/containers/ComposeTab.vue'

let m: Mounted | null = null
afterEach(() => { m?.cleanup(); m = null })

/** compose 接口返回 501 且 reason=compose_unavailable（与后端 ensure_supported 的 detail 同形）。 */
const COMPOSE_MISSING = fakeError(501, 10009, 'container.compose', {
  capability: 'container.manage', reason: 'compose_unavailable',
})

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const hit = [...root.querySelectorAll<HTMLButtonElement>('button')]
    .find((b) => b.textContent?.trim() === text)
  if (!hit) throw new Error(`找不到按钮「${text}」（定位失效会静默空集通过）`)
  return hit
}

describe('Compose Tab · 缺 Compose 插件提示与一键补装', () => {
  it('501 compose_unavailable：给出缺插件说明与安装按钮，点击直接提交安装任务', async () => {
    m = await mountView({
      component: ComposeTab,
      props: { active: true, canManage: true, supported: true },
      perms: ['container.manage', 'container.view', 'task.view'],
      routes: {
        [API.containers.composeProjects()]: COMPOSE_MISSING,
        [API.containers.list()]: [],
        [API.containers.stacks()]: [],
        [API.containers.install()]: () => ({ task_id: '77', package: 'docker.io' }),
        [API.tasks.get(77)]: { state: 'running' },
      },
    })
    const card = m.host.querySelector('.compose-missing')
    expect(card, '缺插件提示卡应渲染').toBeTruthy()
    expect(card!.textContent).toContain('未安装 Docker Compose 插件')
    expect(card!.textContent).toContain('docker-compose-plugin')
    // 通用报错行不应再重复出现（已由专用提示卡承担）
    expect(m.host.querySelector('.err')?.textContent ?? '').not.toContain('当前环境未接入该能力')

    buttonByText(card!, '安装 Docker Compose 插件').click()
    await m.flush()
    await m.flush()
    expect(m.fake.count(API.containers.install(), 'POST')).toBe(1)
    expect(m.fake.lastBody(API.containers.install(), 'POST')).toEqual({ confirm_token: '安装 Docker' })
    m.fake.assertClean()
  })

  it('无 container.manage 权限：不渲染安装按钮，给降级说明', async () => {
    m = await mountView({
      component: ComposeTab,
      props: { active: true, canManage: false, supported: true },
      perms: ['container.view'],
      routes: {
        [API.containers.composeProjects()]: COMPOSE_MISSING,
        [API.containers.list()]: [],
        [API.containers.stacks()]: [],
      },
    })
    const card = m.host.querySelector('.compose-missing')
    expect(card).toBeTruthy()
    expect([...card!.querySelectorAll('button')].map((b) => b.textContent?.trim()))
      .not.toContain('安装 Docker Compose 插件')
    expect(card!.textContent).toContain('需要「容器管理」权限')
    m.fake.assertClean()
  })
})
