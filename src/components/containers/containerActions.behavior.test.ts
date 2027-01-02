// @vitest-environment jsdom
/**
 * 容器启停按钮的真挂载行为测试：
 * 启动请求耗时较长时，「停止」必须保持可点，点它会再发一次 stop 以中断启动。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { mountView, type Mounted } from '@/test/mount'
import ContainersTab from '@/components/containers/ContainersTab.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

function button(label: string): HTMLButtonElement {
  const hit = [...document.querySelectorAll<HTMLButtonElement>('td.acts button')]
    .find((b) => b.getAttribute('aria-label') === label)
  if (!hit) throw new Error(`找不到容器动作按钮 ${label}`)
  return hit
}

describe('容器启动中可停止', () => {
  it('启动请求在途时停止可用，点击会再发 stop 中断', async () => {
    let releaseStart!: () => void
    const startGate = new Promise<void>((r) => { releaseStart = r })
    let startCalls = 0
    m = await mountView({
      component: ContainersTab,
      props: { active: true, canManage: true, canViewLogs: true, supported: true, canExec: true },
      routes: {
        [API.containers.list()]: [
          { id: 'abc123def456', name: 'probe-nginx', image: 'nginx:alpine', state: 'exited',
            status: 'Exited (0) 1 hour ago', ports: '8080->80/tcp', created: '3 hours ago', remark: '' },
        ],
        [API.containers.start('abc123def456')]: async () => {
          startCalls++
          if (startCalls === 1) await startGate
          return {}
        },
        [API.containers.stop('abc123def456')]: {},
      },
    })
    expect(button('启动').disabled).toBe(false)
    button('启动').click()
    await m.flush()
    expect(button('启动').disabled).toBe(true)
    expect(button('停止').disabled).toBe(false)
    expect(button('停止').title).toContain('中断')
    button('停止').click()
    await m.flush()
    expect(m.fake.count(API.containers.stop('abc123def456'), 'POST')).toBe(1)
    releaseStart()
    await m.flush()
  })
})
