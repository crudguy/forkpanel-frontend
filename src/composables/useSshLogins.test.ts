/**
 * SSH 登录 / 爆破记录分区（从 SecurityView 抽离后单测）。
 *
 * 重点钉住：日志来源 unavailable 不是错误、独立失败不牵连别处、
 * 封禁按钮的双门控（权限 + 能力位）、以及非法 IP 不发注定失败的请求。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
}))
vi.mock('@/api/endpoints', () => ({
  API: {
    security: { sshLogins: (q: Record<string, string>) => `/security/ssh-logins?ip=${q.ip}` },
    firewall: { fail2banBan: () => '/firewall/fail2ban/ban' },
  },
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))
vi.mock('@/composables/useTimePref', () => ({ syncTimePrefFromServer: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/composables/useDisplayPrefs', () => ({
  setDisplayPrefsEnabled: vi.fn(), syncDisplayPrefsFromServer: vi.fn().mockResolvedValue(undefined),
}))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useSshLogins } = await import('./useSshLogins')
const { useAuthStore } = await import('@/stores/auth')
const { CAP } = await import('@/api/types')

/** 只配了权限与能力位；其它字段与 Me 对齐（多余字段不影响判据） */
function grant(opts: { perm?: boolean; cap?: boolean } = {}) {
  const auth = useAuthStore()
  auth.me = {
    user: 'admin', role: 'owner',
    permissions: opts.perm === false ? [] : ['firewall.manage'],
    allowed_roots: [], tier: 'standard',
  }
  auth.capabilities = {
    [CAP.FAIL2BAN]: { supported: opts.cap !== false },
  } as never
  return auth
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  vi.mocked(api.get).mockResolvedValue({
    rows: [{ ip: '203.0.113.9', user: 'root', result: 'failed', risk: 'brute' }],
    total: 1, source: 'journald', truncated: false,
  })
})

describe('loadSshLogins：来源与独立失败', () => {
  it('回填 rows/total/source/truncated', async () => {
    const m = useSshLogins()
    await m.loadSshLogins()
    expect(m.sshLogRows.value).toHaveLength(1)
    expect(m.sshLogTotal.value).toBe(1)
    expect(m.sshLogSource.value).toBe('journald')
    expect(m.sshLogTruncated.value).toBe(false)
    expect(m.sshLogLoading.value).toBe(false)
  })

  it('后端没提供日志（unavailable）是事实，不是错误', async () => {
    vi.mocked(api.get).mockResolvedValue({ rows: [], total: 0, source: 'unavailable', truncated: false })
    const m = useSshLogins()
    await m.loadSshLogins()
    expect(m.sshLogSource.value).toBe('unavailable')
    expect(m.sshLogErr.value).toBe('')
  })

  it('rows 不是数组时退化成空表（不让脏数据把渲染打崩）', async () => {
    vi.mocked(api.get).mockResolvedValue({ rows: null, total: 0, source: 'journald', truncated: false })
    const m = useSshLogins()
    await m.loadSshLogins()
    expect(m.sshLogRows.value).toEqual([])
  })

  it('失败只记本分区，并清空上次的行', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('journald 不可读'))
    const m = useSshLogins()
    m.sshLogRows.value = [{ ip: '1.2.3.4' } as never]
    await m.loadSshLogins()
    expect(m.sshLogErr.value).toBe('E:Error: journald 不可读')
    expect(m.sshLogRows.value).toEqual([])
    expect(m.sshLogLoading.value).toBe(false)
  })

  it('重置筛选后按空条件重新查询', async () => {
    const m = useSshLogins()
    m.sshLogQ.value = { ip: '1.2.3.4', user: 'root', result: 'failed', risk: 'brute' }
    m.resetSshLogFilter()
    expect(m.sshLogQ.value).toEqual({ ip: '', user: '', result: '', risk: '' })
    expect(api.get).toHaveBeenCalledWith('/security/ssh-logins?ip=')
  })
})

describe('canBanIp：权限 + 能力位双门控', () => {
  it('两者齐备才可封禁', () => {
    grant()
    const m = useSshLogins()
    expect(m.canBanIp.value).toBe(true)
  })

  it('缺权限点 → 不可封禁', () => {
    grant({ perm: false })
    const m = useSshLogins()
    expect(m.canBanIp.value).toBe(false)
  })

  it('缺 fail2ban 能力位 → 不可封禁', () => {
    grant({ cap: false })
    const m = useSshLogins()
    expect(m.canBanIp.value).toBe(false)
  })
})

describe('banFromLog：就地拦截与如实反馈', () => {
  it('非法 IP 不发请求，原因写在 banErr 与 toast 里', async () => {
    grant()
    const m = useSshLogins()
    await m.banFromLog('999.999.999.999')
    expect(api.post).not.toHaveBeenCalled()
    expect(m.banErr.value).toContain('IP 格式非法')
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('IP 格式非法'), 'warn')
  })

  it('无权限时直接返回，连校验都不做', async () => {
    grant({ perm: false })
    const m = useSshLogins()
    await m.banFromLog('999.999.999.999')
    expect(api.post).not.toHaveBeenCalled()
    expect(m.banErr.value).toBe('')
  })

  it('已封禁时如实说明且不谎称新下发', async () => {
    grant()
    vi.mocked(api.post).mockResolvedValue({ jail: 'sshd', ip: '203.0.113.9', already_banned: true })
    const m = useSshLogins()
    await m.banFromLog('203.0.113.9')
    expect(api.post).toHaveBeenCalledWith('/firewall/fail2ban/ban', { ip: '203.0.113.9' })
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('未重复下发'), 'info')
    expect(m.banBusy.value).toBe('')
  })

  it('失败时 banErr 带目标 IP，动作锁复位', async () => {
    grant()
    vi.mocked(api.post).mockRejectedValue(new Error('nft 拒绝'))
    const m = useSshLogins()
    await m.banFromLog('203.0.113.9')
    expect(m.banErr.value).toContain('203.0.113.9')
    expect(m.banErr.value).toContain('E:Error: nft 拒绝')
    expect(m.banBusy.value).toBe('')
  })
})
