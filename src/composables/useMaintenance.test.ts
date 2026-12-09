/**
 * 面板维护分区（从 SettingsView 抽离后单测）。
 *
 * 重点钉住：升级/重启的**判据形态**（version-changed vs any-response）、
 * 重启请求失败是预期（不得弹错误）、以及公网 IP 只读读取失败静默。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
}))
vi.mock('@/api/endpoints', () => ({
  API: {
    system: {
      upgradeCheck: () => '/system/upgrade/check',
      upgrade: () => '/system/upgrade',
      restart: () => '/system/restart',
      publicIp: () => '/system/public-ip',
    },
  },
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn(), toastError: vi.fn() }))
vi.mock('@/composables/serviceResume', () => ({
  fetchAppVersion: vi.fn(),
  waitForRecovery: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/composables/useTimePref', () => ({ syncTimePrefFromServer: vi.fn() }))
vi.mock('@/composables/useDisplayPrefs', () => ({
  setDisplayPrefsEnabled: vi.fn(), syncDisplayPrefsFromServer: vi.fn(),
}))

const { api } = await import('@/api/client')
const { toast, toastError } = await import('@/composables/useToast')
const { waitForRecovery } = await import('@/composables/serviceResume')
const { useMaintenance } = await import('./useMaintenance')
const { useAuthStore } = await import('@/stores/auth')

function make(appVersion = '0.1.0') {
  const auth = useAuthStore()
  auth.me = {
    user: 'admin', role: 'owner', permissions: ['system.manage'],
    allowed_roots: [], tier: 'standard',
  }
  const report = ref({
    runtime: {},
    deployment: { installation: { app_version: appVersion, can_restart: true, can_upgrade: true } },
  } as never)
  return { ...useMaintenance({ report }), report }
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  vi.mocked(waitForRecovery).mockResolvedValue(undefined)
})

describe('checkUpgrade', () => {
  it('网络失败是 200 + data.error：落到 upgradeErr 而不是整块异常', async () => {
    vi.mocked(api.get).mockResolvedValue({ available: false, error: '连不上 GitHub' })
    const m = make()
    await m.checkUpgrade()
    expect(m.upgradeErr.value).toBe('连不上 GitHub')
    expect(m.upgrade.value).toEqual({ available: false, error: '连不上 GitHub' })
    expect(m.checkingUpgrade.value).toBe(false)
  })

  it('抛错时也给可读错误，不卡在检查中', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('500'))
    const m = make()
    await m.checkUpgrade()
    expect(m.upgradeErr.value).toBe('E:Error: 500')
    expect(m.checkingUpgrade.value).toBe(false)
  })
})

describe('doRestart：请求失败是预期', () => {
  it('POST 失败不弹错误，仍走 any-response 等恢复', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('连接被切断'))
    const m = make()
    await m.doRestart()
    expect(toastError).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('重启已发起'))
    const arg = vi.mocked(waitForRecovery).mock.calls[0][0] as { rule: { kind: string } }
    expect(arg.rule.kind).toBe('any-response')
  })
})

describe('doUpgrade：必须等版本号变化', () => {
  it('带上 latest 版本，并以安装版本为基准判 version-changed', async () => {
    vi.mocked(api.post).mockResolvedValue(undefined)
    const m = make('0.1.0')
    m.upgrade.value = { available: true, latest: 'v0.2.0' } as never
    await m.doUpgrade()
    expect(api.post).toHaveBeenCalledWith('/system/upgrade', { version: 'v0.2.0' })
    const arg = vi.mocked(waitForRecovery).mock.calls[0][0] as { rule: { kind: string; from: string } }
    expect(arg.rule).toEqual({ kind: 'version-changed', from: '0.1.0' })
  })

  it('发起失败：弹错误并复位升级态（不能一直转圈）', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('403'))
    const m = make()
    await m.doUpgrade()
    expect(toastError).toHaveBeenCalled()
    expect(m.upgrading.value).toBe(false)
    expect(waitForRecovery).not.toHaveBeenCalled()
  })
})

describe('公网 IP 核准', () => {
  it('只读读取失败静默（不打红整页）', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('x'))
    const m = make()
    m.loadPublicIp()
    await Promise.resolve()
    expect(m.pubIp.value).toBeNull()
    expect(m.pubIpErr.value).toBe('')
  })

  it('核准成功写回并提示', async () => {
    vi.mocked(api.post).mockResolvedValue({ public_ip: '203.0.113.7' })
    const m = make()
    await m.approvePublicIp()
    expect(m.pubIp.value).toBe('203.0.113.7')
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('203.0.113.7'))
    expect(m.pubIpBusy.value).toBe(false)
  })

  it('核准失败只标本分区', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('探测超时'))
    const m = make()
    await m.approvePublicIp()
    expect(m.pubIpErr.value).toBe('E:Error: 探测超时')
    expect(m.pubIpBusy.value).toBe(false)
  })
})
