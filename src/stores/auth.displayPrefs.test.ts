// @vitest-environment jsdom
/**
 * auth ↔ 显示偏好同步的接线（045）。
 *
 * 「同步模块写对了但 auth 没调」是纯静默失败：tsc / build / 同步模块自己的单测
 * 全都绿，用户却仍然换人继承上一个人的主题。这里用假 API + 真 Pinia 钉住
 * 开启 / 同步 / 清空三处调用，失败时不是靠读源码猜。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { installApiFake } from '@/test/apiFake'
import { API } from '@/api/endpoints'

vi.mock('@/composables/useTimePref', () => ({
  syncTimePrefFromServer: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/composables/useDisplayPrefs', () => ({
  setDisplayPrefsEnabled: vi.fn(),
  syncDisplayPrefsFromServer: vi.fn().mockResolvedValue(undefined),
}))

const { setDisplayPrefsEnabled, syncDisplayPrefsFromServer } = await import('@/composables/useDisplayPrefs')
const { useAuthStore } = await import('./auth')

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
})

describe('auth 与显示偏好同步的接线', () => {
  it('loadMe 成功后先打开出口再同步（回填要能 PATCH）', async () => {
    const auth = useAuthStore()
    const fake = installApiFake({
      [API.auth.me()]: {
        user: 'admin', role: 'owner', permissions: [], allowed_roots: [], tier: 'standard',
        capabilities: {},
      },
      [API.system.capabilities()]: {
        platform: { os: 'linux', arch: 'x86_64', init: 'systemd', distro: 'debian:13', kernel: '6.1' },
        features: {},
      },
    })
    try {
      await auth.loadMe()
    } finally {
      fake.restore()
    }
    expect(setDisplayPrefsEnabled).toHaveBeenCalledWith(true)
    expect(syncDisplayPrefsFromServer).toHaveBeenCalledTimes(1)
  })

  it('同步失败时关闭出口：本机 map 可能是上一个人的，不能再 PATCH 冲掉服务端', async () => {
    vi.mocked(syncDisplayPrefsFromServer).mockRejectedValueOnce(new Error('boom'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const auth = useAuthStore()
    const fake = installApiFake({
      [API.auth.me()]: {
        user: 'admin', role: 'owner', permissions: [], allowed_roots: [], tier: 'standard',
        capabilities: {},
      },
      [API.system.capabilities()]: {
        platform: { os: 'linux', arch: 'x86_64', init: 'systemd', distro: 'debian:13', kernel: '6.1' },
        features: {},
      },
    })
    try {
      await expect(auth.loadMe()).resolves.toBeUndefined()
      expect(setDisplayPrefsEnabled).toHaveBeenCalledWith(false)
      expect(warn).toHaveBeenCalled()
    } finally {
      fake.restore()
      warn.mockRestore()
    }
  })

  it('logout 成功后关闭出口（未登录操作只写本机）', async () => {
    const auth = useAuthStore()
    auth.me = { user: 'admin', role: 'owner', permissions: [], allowed_roots: [], tier: 'standard' }
    const fake = installApiFake({ [API.auth.logout()]: { ok: true } })
    try {
      await auth.logout()
    } finally {
      fake.restore()
    }
    expect(setDisplayPrefsEnabled).toHaveBeenCalledWith(false)
  })

  it('会话失效清状态也关闭出口，避免 401 请求', async () => {
    const auth = useAuthStore()
    auth.me = { user: 'admin', role: 'owner', permissions: [], allowed_roots: [], tier: 'standard' }
    auth.clearSession()
    expect(setDisplayPrefsEnabled).toHaveBeenCalledWith(false)
  })
})
