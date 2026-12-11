/**
 * 设置页「面板维护」分区单测：本页只保留公网 IP 核准。
 *
 * 检查更新 / 执行升级 / 重启面板已统一到右上角版本号入口，其判据形态
 * （version-changed / any-response / after-down）由 TopbarMaintenance 一侧的
 * `scripts/check-maintenance-wait.mjs` 钉住，这里不再重复。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
}))
vi.mock('@/api/endpoints', () => ({
  API: { system: { publicIp: () => '/system/public-ip' } },
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))
vi.mock('@/composables/useTimePref', () => ({ syncTimePrefFromServer: vi.fn() }))
vi.mock('@/composables/useDisplayPrefs', () => ({
  setDisplayPrefsEnabled: vi.fn(), syncDisplayPrefsFromServer: vi.fn(),
}))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useMaintenance } = await import('./useMaintenance')
const { useAuthStore } = await import('@/stores/auth')

function make() {
  const auth = useAuthStore()
  auth.me = {
    user: 'admin', role: 'owner', permissions: ['system.manage'],
    allowed_roots: [], tier: 'standard',
  }
  return useMaintenance()
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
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
