// @vitest-environment jsdom
/**
 * 日志中心「SSH 登录」Tab 行为。
 *
 * 判据落在请求与权限双门控上：打开即读 ssh-logins；有防火墙权限时行内可封禁，
 * 无权限时如实显示「不可管理」且不出现封禁按钮（避免点了才 403）。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { mountView, type Mounted } from '@/test/mount'
import SshLogsView from './SshLogsView.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

const RESP = {
  rows: [
    {
      ts_unix: 1_700_000_000, ip: '203.0.113.7', user: 'admin',
      result: 'failed', risk: 'brute_force', detail: 'Failed password for admin',
    },
  ],
  total: 1,
  source: 'journald',
  truncated: false,
}

describe('日志中心 · SSH 登录', () => {
  it('打开即读取登录记录并渲染风险标签与来源', async () => {
    m = await mountView({
      component: SshLogsView,
      perms: ['security.manage', 'firewall.manage'],
      routes: { [API.security.sshLogins()]: RESP },
    })

    expect(m.fake.count(API.security.sshLogins())).toBeGreaterThan(0)
    expect(m.host.textContent).toContain('203.0.113.7')
    expect(m.host.textContent).toContain('疑似爆破')
    expect(m.host.textContent).toContain('journald')
    expect(m.host.textContent).toContain('共 1 条')

    m.fake.assertClean(); m.cleanup(); m = null
  })

  it('有防火墙权限时可就地封禁来源 IP', async () => {
    m = await mountView({
      component: SshLogsView,
      perms: ['security.manage', 'firewall.manage'],
      routes: {
        [API.security.sshLogins()]: RESP,
        [API.firewall.fail2banBan()]: { jail: 'sshd', ip: '203.0.113.7', already_banned: false },
      },
    })

    const ban = m.host.querySelector<HTMLButtonElement>('button[aria-label="封禁该 IP"]')
    expect(ban, '找不到封禁按钮').toBeTruthy()
    ban!.click()
    await m.flush()

    const call = m.fake.calls.find(c => c.url === API.firewall.fail2banBan() && c.method === 'POST')
    expect(call, '封禁必须真的调用 fail2ban ban 端点').toBeTruthy()
    expect(call!.body).toEqual({ ip: '203.0.113.7' })

    m.fake.assertClean(); m.cleanup(); m = null
  })

  it('无防火墙权限时不出封禁按钮，如实显示不可管理', async () => {
    m = await mountView({
      component: SshLogsView,
      perms: ['security.manage'],
      routes: { [API.security.sshLogins()]: RESP },
    })

    expect(m.host.querySelector('button[aria-label="封禁该 IP"]')).toBeNull()
    expect(m.host.textContent).toContain('不可管理')

    m.fake.assertClean(); m.cleanup(); m = null
  })
})
