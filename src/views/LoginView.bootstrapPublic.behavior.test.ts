// @vitest-environment jsdom
//
/**
 * 首启向导 · 公网 IP 访问时的取码提示（真挂载）。
 *
 * 为什么需要：安装默认可从 http://<公网IP>:<端口> 打开首启注册页，而
 * `GET /api/v1/auth/bootstrap-token` **只对回环 peer 开放**（公网必然 403）。
 * 如果页面仍然显示「从文件读取」，用户点一下只会拿到红色错误，误以为安装坏了。
 * 判据必须是 DOM：非回环时按钮消失、并且真的写明「去服务器终端抄初始化码」。
 */
import { describe, it, expect, afterEach } from 'vitest'
import LoginView from '@/views/LoginView.vue'
import { mountView, type Mounted } from '@/test/mount'
import { API } from '@/api/endpoints'

let m: Mounted | null = null
let originalLocation: Location | undefined

afterEach(() => {
  m?.cleanup(); m = null
  if (originalLocation) {
    Object.defineProperty(window, 'location', { value: originalLocation, configurable: true })
    originalLocation = undefined
  }
})

async function mountBootstrap() {
  m = await mountView({
    component: LoginView,
    routes: {
      [API.auth.status()]: { needs_bootstrap: true, token_active: true },
    },
  })
  await m.flush()
  return m
}

function fakeHostname(host: string) {
  originalLocation = window.location
  Object.defineProperty(window, 'location', {
    value: { ...window.location, hostname: host },
    configurable: true,
  })
}

const readBtn = (host: HTMLElement) =>
  Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('从文件读取'))

describe('LoginView · 首启向导取码入口', () => {
  it('本机回环访问保留「从文件读取」按钮', async () => {
    fakeHostname('127.0.0.1')
    const h = await mountBootstrap()
    expect(readBtn(h.host), '本机访问应能直接读 root-only 文件').toBeTruthy()
  })

  it('公网 IP 访问不显示「从文件读取」，改为提示去安装输出/服务器终端抄码', async () => {
    fakeHostname('203.0.113.7')
    const h = await mountBootstrap()
    expect(readBtn(h.host), '公网点击必然 403，按钮不该出现').toBeFalsy()
    expect(h.host.textContent).toContain('安装输出')
    expect(h.host.textContent).toContain('服务器终端')
    expect(h.host.textContent).toContain('30 分钟')
  })
})
