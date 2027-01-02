// @vitest-environment jsdom
/**
 * Compose 生命周期按钮的行为测试：
 * `up` 请求耗时较长时，「停止」必须保持可点，点它会再发一次 stop 中断启动。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { mountView, type Mounted } from '@/test/mount'
import ComposeTab from '@/components/containers/ComposeTab.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

function actionButton(label: string): HTMLButtonElement {
  const hit = [...document.querySelectorAll<HTMLButtonElement>('.drill-head button')]
    .find((b) => (b.textContent ?? '').trim() === label)
  if (!hit) throw new Error(`找不到 Compose 动作按钮 ${label}`)
  return hit
}

describe('Compose 启动中可停止', () => {
  it('up 请求在途时停止可用，点击会再发 stop 中断', async () => {
    let releaseUp!: () => void
    const upGate = new Promise<void>((r) => { releaseUp = r })
    let upCalls = 0
    m = await mountView({
      component: ComposeTab,
      props: { active: true, canManage: true, supported: true },
      routes: {
        [API.containers.composeProjects()]: [
          { name: 'demo', status: 'running(1)', config_files: '/srv/demo/compose.yaml' },
        ],
        [API.containers.list()]: [
          { id: 'abc123def456', name: 'demo-web-1', state: 'running', image: 'nginx:alpine',
            compose_project: 'demo', compose_service: 'web' },
        ],
        [API.containers.stacks()]: [],
        [API.containers.composeAct('demo')]: async (ctx: { body: unknown }) => {
          const body = ctx.body as { action: string }
          if (body.action === 'up') {
            upCalls++
            if (upCalls === 1) await upGate
          }
          return {}
        },
      },
    })
    document.querySelector<HTMLButtonElement>('.drill-toggle')?.click()
    await m.flush()
    expect(actionButton('停止').disabled).toBe(false)
    actionButton('启动 up').click()
    await m.flush()
    expect(actionButton('启动 up').disabled).toBe(true)
    expect(actionButton('停止').disabled).toBe(false)
    actionButton('停止').click()
    await m.flush()
    expect(m.fake.count(API.containers.composeAct('demo'), 'POST')).toBe(2)
    expect(m.fake.lastBody(API.containers.composeAct('demo'), 'POST')).toEqual({ action: 'stop' })
    releaseUp()
    await m.flush()
  })
})
