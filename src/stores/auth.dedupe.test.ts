// @vitest-environment jsdom
/**
 * `loadMe` 去重（复盘 S-01）。
 *
 * 一次 loadMe 串起 auth/me + system/capabilities + preferences×2，而路由守卫
 * （`router/index.ts`）与首页挂载（`DashboardView.vue`）各调一次——不短路的话
 * 默认落地页每次刷新/登录都白打 4 个请求，display prefs 的「开出口 → 同步」
 * 还会跑两遍。
 *
 * 为什么不用纯逻辑单测：去重发生在 store 与真实 API 的接线上，「有没有发第二个
 * 请求」只有拦住 fetch 才看得见。两个用例分别钉住「已登录短路」与「并发共用
 * 在途 Promise」，第三个防止失败后永久卡死（在途标记没清理）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { installApiFake, fakeError } from '@/test/apiFake'
import { API } from '@/api/endpoints'
import { useAuthStore, type Me } from './auth'

// 偏好同步另有测试；这里只关心请求轮次，压成空实现。
vi.mock('@/composables/useTimePref', () => ({
  syncTimePrefFromServer: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/composables/useDisplayPrefs', () => ({
  setDisplayPrefsEnabled: vi.fn(),
  syncDisplayPrefsFromServer: vi.fn().mockResolvedValue(undefined),
}))

const ME: Me & { capabilities: Record<string, never> } = {
  user: 'admin', role: 'owner', permissions: [], allowed_roots: [], tier: 'standard',
  capabilities: {},
}
const CAPS = {
  platform: { os: 'linux', arch: 'x86_64', init: 'systemd', distro: 'debian:13', kernel: '6.1' },
  features: {},
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('auth.loadMe 去重', () => {
  it('已登录时再次调用直接返回，不再发请求（首页挂载不再重复拉 4 个请求）', async () => {
    const auth = useAuthStore()
    auth.me = { user: 'admin', role: 'owner', permissions: [], allowed_roots: [], tier: 'standard' }
    const fake = installApiFake({})
    try {
      await expect(auth.loadMe()).resolves.toBeUndefined()
      expect(fake.calls).toHaveLength(0)
      fake.assertClean()
    } finally {
      fake.restore()
    }
  })

  it('并发调用共用同一个在途 Promise：auth/me 与 capabilities 各只发一次', async () => {
    const auth = useAuthStore()
    const fake = installApiFake({
      [API.auth.me()]: ME,
      [API.system.capabilities()]: CAPS,
    })
    try {
      await Promise.all([auth.loadMe(), auth.loadMe()])
      expect(fake.count(API.auth.me())).toBe(1)
      expect(fake.count(API.system.capabilities())).toBe(1)
      expect(auth.loggedIn).toBe(true)
      fake.assertClean()
    } finally {
      fake.restore()
    }
  })

  it('失败后清掉在途标记：下一次调用会真的重试，而不是永远拿到同一个失败 Promise', async () => {
    const auth = useAuthStore()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fake = installApiFake({ [API.auth.me()]: fakeError(401, 10001, '未登录') })
    try {
      await expect(auth.loadMe()).rejects.toThrow()
      await expect(auth.loadMe()).rejects.toThrow()
      expect(fake.count(API.auth.me())).toBe(2)
      expect(auth.loggedIn).toBe(false)
    } finally {
      fake.restore()
      warn.mockRestore()
    }
  })
})
