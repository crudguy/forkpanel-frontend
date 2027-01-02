// @vitest-environment jsdom
//
/**
 * 登录页 MFA 分支的**真挂载**行为测试。
 *
 * 为什么必须真挂载：2026-12-08 的真机 bug 是「提示需要动态口令，但输入框永远不出现」。
 * 根因是前端等 10010、后端发 10001——只测 errorText 或只读源码都发现不了，
 * 必须让真实表单提交一次，再到 DOM 里找那个 input。
 */
import { describe, it, expect, afterEach } from 'vitest'
import LoginView from '@/views/LoginView.vue'
import { mountView, type Mounted } from '@/test/mount'
import { API } from '@/api/endpoints'
import { fakeError } from '@/test/apiFake'

let m: Mounted | null = null
afterEach(() => { m?.cleanup(); m = null })

function setVal(el: HTMLInputElement, v: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

async function mountLogin(onLogin: (call: { method: string; body: unknown }) => unknown) {
  m = await mountView({
    component: LoginView,
    routes: {
      [API.auth.status()]: { needs_bootstrap: false, token_active: false },
      [API.auth.login()]: onLogin,
    },
  })
  await m.flush()
  return m
}

function form(host: HTMLElement): HTMLFormElement {
  const f = host.querySelector('form.card') as HTMLFormElement | null
  expect(f, '常规登录表单必须真实渲染').toBeTruthy()
  return f!
}

function totpInput(host: HTMLElement): HTMLInputElement | null {
  return host.querySelector('input[autocomplete="one-time-code"]')
}

describe('LoginView · 两步验证登录', () => {
  it('初始不显示动态口令框；后端回 10010 后才出现并随第二次提交带上', async () => {
    let n = 0
    const h = await mountLogin(() => {
      n += 1
      return n === 1
        ? fakeError(400, 10010, 'mfa code required', { field: 'totp' })
        : fakeError(401, 10002, 'not authenticated')
    })

    expect(totpInput(h.host), '未启 MFA 的账号不该看到多余输入框').toBeNull()

    const f = form(h.host)
    const inputs = f.querySelectorAll('input')
    setVal(inputs[0] as HTMLInputElement, 'admin')
    setVal(inputs[1] as HTMLInputElement, 'CorrectHorse123!')
    await h.flush()
    ;(f.querySelector('button[type=submit]') as HTMLButtonElement).click()
    await h.flush()

    const box = totpInput(h.host)
    expect(box, '10010 必须让动态口令输入框真实出现在 DOM 里').toBeTruthy()
    expect(f.textContent).toContain('两步验证')

    setVal(box!, '123456')
    await h.flush()
    ;(f.querySelector('button[type=submit]') as HTMLButtonElement).click()
    await h.flush()

    const body = h.fake.lastBody(API.auth.login(), 'POST') as Record<string, unknown>
    expect(body.totp, '第二次提交必须把动态口令带给后端').toBe('123456')
    expect(body.username).toBe('admin')
    h.fake.assertClean()
  })

  it('10001 不得误触发动态口令框（它是通用参数错误，不是 MFA 信号）', async () => {
    const h = await mountLogin(() => fakeError(400, 10001, 'invalid input', { field: 'username' }))
    const f = form(h.host)
    const inputs = f.querySelectorAll('input')
    setVal(inputs[0] as HTMLInputElement, 'admin')
    setVal(inputs[1] as HTMLInputElement, 'whatever')
    await h.flush()
    ;(f.querySelector('button[type=submit]') as HTMLButtonElement).click()
    await h.flush()

    expect(totpInput(h.host), '10001 不能让静态输入框乱冒出来').toBeNull()
    h.fake.assertClean()
  })

  it('MFA 开启后口令错误回 10002 时给出针对性提示，不再说「重新登录」', async () => {
    let n = 0
    const h = await mountLogin(() => {
      n += 1
      return n === 1
        ? fakeError(400, 10010, 'mfa code required')
        : fakeError(401, 10002, 'not authenticated')
    })
    const f = form(h.host)
    setVal(f.querySelectorAll('input')[0] as HTMLInputElement, 'admin')
    setVal(f.querySelectorAll('input')[1] as HTMLInputElement, 'CorrectHorse123!')
    await h.flush()
    ;(f.querySelector('button[type=submit]') as HTMLButtonElement).click()
    await h.flush()

    const box = totpInput(h.host)
    expect(box, '10010 必须先把动态口令输入框显示出来').toBeTruthy()
    setVal(box!, '000000')
    await h.flush()
    ;(f.querySelector('button[type=submit]') as HTMLButtonElement).click()
    await h.flush()

    expect(f.textContent).toContain('动态口令不正确')
    expect(f.textContent).not.toContain('重新登录')
    h.fake.assertClean()
  })
})
