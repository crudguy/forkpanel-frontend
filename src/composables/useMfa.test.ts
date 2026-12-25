/**
 * 两步验证分区（从 SecurityView 抽离后单测）。
 *
 * 重点钉住：启用态初值必须来自 /auth/me（审计 F8，不能靠错误文案反推）、
 * 启用 MFA 必须复核当前口令并把 password 发给 enroll（后端已强制）、
 * 关闭 MFA 需要真实第二因子、以及启用/关闭弹窗的错误留在弹窗里。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/client', () => ({
  api: { post: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
  // useMfa 只把 ApiError 当类型用（esbuild 会剪掉该导入），这里补上以防实现侧
  // 将来真的 instanceof 检查时报「No ApiError export is defined on the mock」。
  ApiError: class extends Error {
    status?: number
    detail?: unknown
  },
}))
vi.mock('@/api/endpoints', () => ({
  API: {
    auth: {
      mfaEnroll: () => '/auth/mfa/enroll',
      mfaVerify: () => '/auth/mfa/verify',
      mfaDisable: () => '/auth/mfa/disable',
    },
  },
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))
vi.mock('@/composables/useModal', () => ({ useModal: () => ({ close: vi.fn() }) }))
vi.mock('@/composables/useTimePref', () => ({ syncTimePrefFromServer: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/composables/useDisplayPrefs', () => ({
  setDisplayPrefsEnabled: vi.fn(), syncDisplayPrefsFromServer: vi.fn().mockResolvedValue(undefined),
}))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useMfa } = await import('./useMfa')
const { useAuthStore } = await import('@/stores/auth')

function make(mfaEnabled?: boolean) {
  const auth = useAuthStore()
  auth.me = {
    user: 'admin', role: 'owner', permissions: [], allowed_roots: [], tier: 'standard',
    mfa_enabled: mfaEnabled,
  }
  const acting = ref(false)
  const error = ref('')
  return { ...useMfa({ acting, error }), acting, error, auth }
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
})

describe('mfaEnabled 初值', () => {
  it('取 /auth/me 权威下发：已启用的用户刷新后仍是已启用', () => {
    const m = make(true)
    expect(m.mfaEnabled.value).toBe(true)
  })

  it('旧后端无该字段 → 按未启用（undefined 不当真）', () => {
    const m = make(undefined)
    expect(m.mfaEnabled.value).toBe(false)
  })
})

describe('doEnroll / doVerify', () => {
  it('打开口令复核弹窗：清空上次输入与错误，但不发请求', () => {
    const m = make(false)
    m.mfaEnrollPwd.value = '上次残留'
    m.mfaEnrollPwdErr.value = '旧错误'
    m.mfaEnrollErr.value = '旧错误'
    m.openEnroll()
    expect(m.enableMfa.value).toBe(true)
    expect(m.mfaEnrollPwd.value).toBe('')
    expect(m.mfaEnrollPwdErr.value).toBe('')
    expect(m.mfaEnrollErr.value).toBe('')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('口令为空：不发请求，字段级提示（与改密表单同口径）', async () => {
    const m = make(false)
    m.enableMfa.value = true
    // 口令不做 trim：空格也可能是本人的真实口令，只挡「一个字都没输」。
    m.mfaEnrollPwd.value = ''
    await m.doEnroll()
    expect(api.post).not.toHaveBeenCalled()
    expect(m.mfaEnrollPwdErr.value).toBe('请输入当前口令')
    expect(m.mfaEnrollErr.value).toBe('')
    expect(m.error.value).toBe('')
  })

  it('提交时把 password 一起发给 enroll，成功后展示密钥材料并关闭弹窗', async () => {
    vi.mocked(api.post).mockResolvedValue({
      secret: 'ABC', otpauth_uri: 'otpauth://x', recovery_codes: ['c1'],
    })
    const m = make(false)
    m.openEnroll()
    m.mfaEnrollPwd.value = 's3cret-pass-123'
    m.mfaCode.value = '残留'
    await m.doEnroll()
    expect(api.post).toHaveBeenCalledWith('/auth/mfa/enroll', { password: 's3cret-pass-123' })
    expect(m.mfaEnrolling.value!.secret).toBe('ABC')
    expect(m.mfaCode.value).toBe('')
    expect(m.enableMfa.value).toBe(false)
    expect(m.mfaEnrollPwd.value).toBe('')
    expect(m.acting.value).toBe(false)
  })

  it('口令被后端拒绝（400 + detail.field=password）：错误落在输入框，弹窗不关、不写密钥', async () => {
    const err = Object.assign(new Error('当前口令不正确'), {
      status: 400, detail: { field: 'password' },
    })
    vi.mocked(api.post).mockRejectedValue(err)
    const m = make(false)
    m.openEnroll()
    m.mfaEnrollPwd.value = 'wrong-pass'
    await m.doEnroll()
    expect(m.mfaEnrollPwdErr.value).toBe('当前口令不正确')
    expect(m.mfaEnrollErr.value).toBe('')
    expect(m.error.value).toBe('')
    expect(m.enableMfa.value).toBe(true)
    expect(m.mfaEnrolling.value).toBeNull()
    expect(m.acting.value).toBe(false)
  })

  it('归属不到输入框的失败（如已启用 MFA）：错误留在弹窗 err-bar，不占用页面错误位', async () => {
    const err = Object.assign(new Error('已启用 MFA；如需更换请先关闭'), {
      status: 400, detail: { field: 'mfa' },
    })
    vi.mocked(api.post).mockRejectedValue(err)
    const m = make(false)
    m.openEnroll()
    m.mfaEnrollPwd.value = 's3cret-pass-123'
    await m.doEnroll()
    expect(m.mfaEnrollErr.value).toBe('E:Error: 已启用 MFA；如需更换请先关闭')
    expect(m.mfaEnrollPwdErr.value).toBe('')
    expect(m.error.value).toBe('')
    expect(m.enableMfa.value).toBe(true)
    expect(m.mfaEnrolling.value).toBeNull()
  })

  it('校验成功：启用态与 auth.me 同步更新', async () => {
    vi.mocked(api.post).mockResolvedValue(undefined)
    const m = make(false)
    m.mfaCode.value = '123456'
    await m.doVerify()
    expect(api.post).toHaveBeenCalledWith('/auth/mfa/verify', { code: '123456' })
    expect(m.mfaEnabled.value).toBe(true)
    expect(m.auth.me!.mfa_enabled).toBe(true)
    expect(m.mfaEnrolling.value).toBeNull()
    expect(toast).toHaveBeenCalled()
  })

  it('校验失败：错误进页面错误位，启用态不得假装成功', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('口令错误'))
    const m = make(false)
    m.mfaCode.value = '000000'
    await m.doVerify()
    expect(m.error.value).toBe('E:Error: 口令错误')
    expect(m.mfaEnabled.value).toBe(false)
    expect(m.acting.value).toBe(false)
  })
})

describe('doDisable：第二因子', () => {
  it('空码不发请求', async () => {
    const m = make(true)
    m.mfaDisableCode.value = '   '
    await m.doDisable()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('成功：关闭启用态并同步 auth.me', async () => {
    vi.mocked(api.post).mockResolvedValue(undefined)
    const m = make(true)
    m.disableMfa.value = true
    m.mfaDisableCode.value = '123456'
    await m.doDisable()
    expect(api.post).toHaveBeenCalledWith('/auth/mfa/disable', { code: '123456' })
    expect(m.mfaEnabled.value).toBe(false)
    expect(m.auth.me!.mfa_enabled).toBe(false)
    expect(m.disableMfa.value).toBe(false)
    expect(m.mfaDisableCode.value).toBe('')
  })

  it('失败：错误留在弹窗里，页面错误位不被占用', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('恢复码已用过'))
    const m = make(true)
    m.disableMfa.value = true
    m.mfaDisableCode.value = 'bad-code'
    await m.doDisable()
    expect(m.mfaDisableError.value).toBe('E:Error: 恢复码已用过')
    expect(m.error.value).toBe('')
    expect(m.disableMfa.value).toBe(true)
    expect(m.mfaEnabled.value).toBe(true)
    expect(m.acting.value).toBe(false)
  })
})
