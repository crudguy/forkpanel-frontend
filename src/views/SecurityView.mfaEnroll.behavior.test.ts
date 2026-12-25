// @vitest-environment jsdom
/**
 * 启用 MFA 的口令复核——真挂载行为测试。
 *
 * 背景：后端 `POST /auth/mfa/enroll` 已强制带 `password`（会话被劫持时不能直接
 * 自绑第二因子），不传会 400 且**不写密钥**。前端因此把「启用 MFA」改成先弹口令框。
 *
 * 这里钉住四件只有真挂载才能验到的事（单测覆盖的是 composable 分支，挡不住
 * 视图忘了接线 / 弹窗被遮罩挡住错误）：
 *  1. 点「启用 MFA」不直接发请求，弹的是口令框，且 autocomplete 不是能被浏览器
 *     自动填充的取值（填进来等于复核这一关被绕过）；
 *  2. 口令为空时只出字段提示、一个请求都不发；
 *  3. 后端拒绝口令（400 + detail.field=password）时错误**在弹窗里**——页面级
 *     `.err` 会被 .mask 挡住，用户看不到；
 *  4. 填了口令后请求体真的带 `password`（后端契约的唯一要点），成功才出密钥材料。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import SecurityView from '@/views/SecurityView.vue'
import { mountView, type Mounted } from '@/test/mount'
import { fakeError, type FakeRoute } from '@/test/apiFake'

let m: Mounted | null = null
afterEach(() => { m?.cleanup(); m = null })

const ENROLL = {
  secret: 'JBSWY3DPEHPK3PXP',
  otpauth_uri:
    'otpauth://totp/ForkPanel:admin?secret=JBSWY3DPEHPK3PXP&issuer=ForkPanel&digits=6&period=30',
  recovery_codes: ['aaaa-bbbb-cccc'],
}

/** SecurityView 挂载时的固定请求集合（与 mfaQrTile 行为测试同一套，assertClean 要求全登记）。 */
function routes(enroll: FakeRoute): Record<string, FakeRoute> {
  return {
    [API.security.baseline()]: [],
    [API.security.sessions()]: { sessions: [] },
    [API.security.sshPort()]: {
      effective: 22, explicit: false, source_file: '/etc/ssh/sshd_config',
      configured: [22], sshd_present: true,
    },
    [API.security.sshLogins()]: { rows: [], total: 0, source: 'unavailable', truncated: false },
    [API.auth.mfaEnroll()]: enroll,
  }
}

function button(text: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll('button')]
    .find((b) => (b.textContent ?? '').includes(text)) as HTMLButtonElement | undefined
}

async function openEnrollPrompt() {
  m = await mountView({ component: SecurityView, routes: routes(ENROLL) })
  const btn = [...m.host.querySelectorAll('button')]
    .find((b) => (b.textContent ?? '').includes('启用 MFA'))
  expect(btn, '「启用 MFA」按钮不存在，测试前提已失效').toBeTruthy()
  btn!.click()
  await m.flush()
}

async function typePassword(value: string) {
  const input = document.body.querySelector<HTMLInputElement>('input[type="password"]')
  expect(input, '口令复核输入框未渲染').toBeTruthy()
  input!.value = value
  input!.dispatchEvent(new Event('input'))
  await m!.flush()
}

describe('启用 MFA：口令复核', () => {
  it('入口先出口令框（不许浏览器自动填充），不直接 enroll', async () => {
    await openEnrollPrompt()
    const input = document.body.querySelector<HTMLInputElement>('input[type="password"]')
    expect(input, '口令框未渲染：启用 MFA 又被改成直接调接口了').toBeTruthy()
    expect(input!.getAttribute('autocomplete')).toBe('new-password')
    expect(m!.fake.count(API.auth.mfaEnroll(), 'POST')).toBe(0)
    expect(m!.host.querySelector('.qr-tile')).toBeNull()
  })

  it('口令为空：只出字段提示，不发请求', async () => {
    await openEnrollPrompt()
    button('确认启用')!.click()
    await m!.flush()
    expect(document.body.querySelector('.field-err')?.textContent?.trim()).toBe('请输入当前口令')
    expect(m!.fake.count(API.auth.mfaEnroll(), 'POST')).toBe(0)
    expect(m!.host.querySelector('.qr-tile')).toBeNull()
    m!.fake.assertClean()
  })

  it('口令被拒（400 + detail.field=password）：错误在弹窗里，页面级错误位不占用', async () => {
    m = await mountView({
      component: SecurityView,
      routes: routes(fakeError(400, 10001, '当前口令不正确', { field: 'password' })),
    })
    ;[...m.host.querySelectorAll('button')]
      .find((b) => (b.textContent ?? '').includes('启用 MFA'))!.click()
    await m.flush()
    await typePassword('wrong-pass')
    button('确认启用')!.click()
    await m.flush()

    expect(document.body.querySelector('.field-err')?.textContent?.trim()).toBe('当前口令不正确')
    // 弹窗还在（input 仍在 DOM），密钥材料没出现
    expect(document.body.querySelector('input[type="password"]')).toBeTruthy()
    expect(m.host.querySelector('.qr-tile')).toBeNull()
    // 页面级 .err 在遮罩之下，绝不能把唯一线索放那儿
    expect(m.host.querySelector('.err')).toBeNull()
    m.fake.assertClean()
  })

  it('提交口令：请求体带 password，成功后才展示密钥材料', async () => {
    await openEnrollPrompt()
    await typePassword('s3cret-pass-123')
    button('确认启用')!.click()
    await m!.flush()

    expect(m!.fake.lastBody(API.auth.mfaEnroll(), 'POST')).toEqual({ password: 's3cret-pass-123' })
    expect(m!.host.querySelector('.qr-tile')).toBeTruthy()
    expect(m!.host.textContent ?? '').toContain('aaaa-bbbb-cccc')
    m!.fake.assertClean()
  })
})
