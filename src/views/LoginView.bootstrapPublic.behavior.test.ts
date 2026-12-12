// @vitest-environment jsdom
//
/**
 * 首启向导 · 初始化码只手工输入（真挂载）。
 *
 * 用户反馈的核心风险：页面若有「从文件读取」按钮，看起来就像任何访问者都能
 * 取到 root-only 令牌。服务端已彻底删除 Web 取码端点；UI 也必须同时删除该按钮，
 * 且无论从本机回环还是公网 IP 打开，都只提示去安装输出 / 服务器终端抄码。
 * 判据必须是真实 DOM，而不是源码字符串。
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

describe('LoginView · 首启向导初始化码入口', () => {
  it('本机回环访问也不显示「从文件读取」，避免暗示可从 Web 取码', async () => {
    fakeHostname('127.0.0.1')
    const h = await mountBootstrap()
    expect(readBtn(h.host), '服务端无取码端点，UI 不得保留该按钮').toBeFalsy()
  })

  it('公网 IP 访问只提示去安装输出/服务器终端手工抄码', async () => {
    fakeHostname('203.0.113.7')
    const h = await mountBootstrap()
    expect(readBtn(h.host), '公网访问更不该出现取码按钮').toBeFalsy()
    expect(h.host.textContent).toContain('安装输出')
    expect(h.host.textContent).toContain('服务器终端')
    expect(h.host.textContent).toContain('30 分钟')
  })
})
