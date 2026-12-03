// @vitest-environment jsdom
// 管理模式：必须真的弹窗、真的 POST 提权、真的把到期时间写回会话；
// 未绑 MFA 的账号不能出现入口（否则点开只会得到一句无意义的报错）。
import { afterEach, describe, expect, it } from 'vitest'
import ManagementMode from './ManagementMode.vue'
import { API } from '@/api/endpoints'
import { fakeError } from '@/test/apiFake'
import { mountView, type Mounted } from '@/test/mount'
import { clearToasts, toastTexts, withToastHost } from '@/test/toastHarness'

let m: Mounted | null = null
afterEach(() => {
  m?.cleanup()
  m = null
  document.body.innerHTML = ''
})

async function mountMode(resp: object | ReturnType<typeof fakeError>, mfa = true) {
  clearToasts()
  m = await mountView({
    component: withToastHost(ManagementMode),
    perms: ['system.manage'],
    routes: { [API.auth.elevate()]: resp },
  })
  if (mfa) {
    m.auth.me!.mfa_enabled = true
    await m.flush()
  }
  return m
}

function chip(host: HTMLElement): HTMLButtonElement {
  const b = host.querySelector<HTMLButtonElement>('.mode-chip')
  expect(b, '管理模式入口必须渲染').toBeTruthy()
  return b!
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.mask [role="dialog"]')
}

describe('管理模式入口', () => {
  /**
   * 这里曾经断言「未绑定 MFA 就不渲染入口」。那样做的后果是**提示与入口对不上**：
   * 终端页 / 容器终端报「请先点击顶栏『管理模式』」，而未绑 MFA 的账号顶栏
   * 根本没有这个按钮——用户被卡死在一条指向空气的提示上。
   * 现在入口按权限常驻，未绑 MFA 时置灰并引导去绑定（点一下就跳「安全」页）。
   */
  it('未绑定 MFA：入口仍可见，点击给绑定引导且不弹口令框', async () => {
    const v = await mountMode({ elevated_until: 0 }, false)
    const c = v.host.querySelector<HTMLButtonElement>('.mode-chip')
    expect(c, '入口必须可见——否则别处"点顶栏管理模式"的提示无处可点').toBeTruthy()
    expect(c!.classList.contains('off'), '未绑 MFA 时应有 off 态（置灰虚线）').toBe(true)

    c!.click()
    await v.flush()
    expect(dialog(), '未绑定 MFA 不应弹出口令框').toBeNull()
    expect(toastTexts().join(' '), '必须告诉用户去哪绑').toMatch(/两步验证/)
    v.fake.assertClean()
  })

  it('已绑 MFA：点击开口令框，POST 成功后会话到期时间更新', async () => {
    const exp = Math.floor(Date.now() / 1000) + 900
    const v = await mountMode({ elevated_until: exp })
    expect(chip(v.host).textContent).toContain('管理模式')
    expect(dialog()).toBeNull()

    chip(v.host).click()
    await v.flush()
    const input = document.querySelector<HTMLInputElement>('.mask input[type="text"]')!
    expect(input).toBeTruthy()
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(input, '123456')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await v.flush()
    ;[...document.querySelectorAll<HTMLButtonElement>('.mask button')]
      .find((b) => b.textContent?.includes('进入管理模式'))!.click()
    await v.flush()

    expect(v.fake.count(API.auth.elevate(), 'POST')).toBe(1)
    expect(v.fake.lastBody(API.auth.elevate(), 'POST')).toEqual({ code: '123456' })
    expect(v.auth.me!.elevated_until).toBe(exp)
    expect(toastTexts().some((t) => t.includes('管理模式已开启'))).toBe(true)
    expect(dialog()).toBeNull()
    v.fake.assertClean()
  })

  it('提权失败时中文原因留在弹窗内，会话仍为未提权', async () => {
    const v = await mountMode(fakeError(400, 10014, '动态口令不正确'))
    chip(v.host).click()
    await v.flush()
    const input = document.querySelector<HTMLInputElement>('.mask input[type="text"]')!
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(input, '000000')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await v.flush()
    ;[...document.querySelectorAll<HTMLButtonElement>('.mask button')]
      .find((b) => b.textContent?.includes('进入管理模式'))!.click()
    await v.flush()

    expect(dialog()!.textContent).toContain('动态口令不正确')
    expect(v.auth.me!.elevated_until ?? 0).toBe(0)
    v.fake.assertClean()
  })

  it('收到 10013 事件时自动弹出提权框，不需要用户找入口', async () => {
    const v = await mountMode({ elevated_until: 0 })
    expect(dialog()).toBeNull()
    window.dispatchEvent(new CustomEvent('panel:elevation-required'))
    await v.flush()
    expect(dialog()!.textContent).toContain('管理模式')
    v.fake.assertClean()
  })
})
