/**
 * 安全中心「两步验证（MFA / TOTP）」分区（从 SecurityView 抽离）。
 *
 * 四个刻意的选择：
 *  1. `mfaEnabled` 初值取 `/auth/me` 权威下发（审计 F8）。此前初值恒 false
 *     且挂载时无查询，已启用 MFA 的用户刷新后显示「未启用」；
 *     更不能靠「重复 enroll 的 400 文案含已启用」反推——后端改文案即失效。
 *  2. 关闭 MFA 要出示**第二因子**（动态口令/恢复码）——那是真实凭据而非确认词，
 *     所以用专用输入弹窗，不走 ConfirmDialog 的确认词模式。
 *  3. 关闭弹窗内的错误必须留在弹窗里：页面级 error 会被 .mask 挡住。
 *  4. 启用前要复核**当前登录口令**（后端 enroll 已强制 password，失败不写密钥）：
 *     enroll 写入的是长期第二因子，会话被劫持后若可直接自绑，攻击者既持久化控制、
 *     又可能把本人锁在门外。口令输入沿用 change_password 的表单习惯——
 *     输入框下挂字段级错误（空值 / 400+detail.field=password），归属不到输入框的
 *     服务端错误才落到弹窗内的 err-bar（同样是「不能被 .mask 挡」的理由）。
 */
import { ref, type Ref } from 'vue'
import { api, errorText, ApiError } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { toast } from '@/composables/useToast'
import { useModal } from '@/composables/useModal'

export interface MfaEnroll { secret: string; otpauth_uri: string; recovery_codes: string[] }

export interface MfaDeps {
  /** 全页共享的动作锁 */
  acting: Ref<boolean>
  /** 页面级错误位（verify 用；启用/关闭弹窗各用局部错误位） */
  error: Ref<string>
}

export function useMfa(deps: MfaDeps) {
  const auth = useAuthStore()

  const mfaEnrolling = ref<MfaEnroll | null>(null)
  const mfaCode = ref('')
  const mfaEnabled = ref(auth.me?.mfa_enabled ?? false)

  /** 启用 MFA 的口令复核弹窗开关 */
  const enableMfa = ref(false)
  const mfaEnrollPwd = ref('')
  /** 口令输入框下的字段级错误（空值 / 400 + detail.field=password） */
  const mfaEnrollPwdErr = ref('')
  /** 归属不到口令输入框的服务端错误（如「已启用 MFA；如需更换请先关闭」） */
  const mfaEnrollErr = ref('')
  const mfaEnrollBox = ref<HTMLElement | null>(null)
  const { close: closeEnroll } = useModal(
    () => enableMfa.value, mfaEnrollBox,
    () => {
      enableMfa.value = false
      mfaEnrollPwd.value = ''
      mfaEnrollPwdErr.value = ''
      mfaEnrollErr.value = ''
    },
  )

  /** 打开口令复核弹窗：每次重置输入，并把上一次的页面级错误收掉（否则关掉弹窗才看见） */
  function openEnroll() {
    if (deps.acting.value) return
    mfaEnrollPwd.value = ''
    mfaEnrollPwdErr.value = ''
    mfaEnrollErr.value = ''
    deps.error.value = ''
    enableMfa.value = true
  }

  async function doEnroll() {
    if (deps.acting.value) return
    // 错误与空值口径与 change_password 一致：先清错、空值不发请求直接挂字段错
    mfaEnrollPwdErr.value = ''
    mfaEnrollErr.value = ''
    if (!mfaEnrollPwd.value) { mfaEnrollPwdErr.value = '请输入当前口令'; return }
    deps.acting.value = true
    try {
      mfaEnrolling.value = await api.post<MfaEnroll>(
        API.auth.mfaEnroll(), { password: mfaEnrollPwd.value },
      )
      mfaCode.value = ''
      // 成功即卸载弹窗（与 doDisable 同一写法）：紧接着要展示密钥/恢复码，
      // 不能让遮罩继续挡着。
      enableMfa.value = false
      mfaEnrollPwd.value = ''
    } catch (e) {
      const detail = (e as ApiError).detail as { field?: string } | undefined
      // 后端拒绝口令时字段名就是 password → 落到输入框下，与「当前密码不正确」同款
      if ((e as ApiError).status === 400 && detail?.field === 'password') {
        mfaEnrollPwdErr.value = '当前口令不正确'
      } else { mfaEnrollErr.value = errorText(e) }
    } finally { deps.acting.value = false }
  }

  async function doVerify() {
    deps.error.value = ''
    deps.acting.value = true
    try {
      await api.post(API.auth.mfaVerify(), { code: mfaCode.value.trim() })
      mfaEnabled.value = true
      if (auth.me) auth.me.mfa_enabled = true
      mfaEnrolling.value = null
      mfaCode.value = ''
      toast('MFA 已启用：下次登录需额外输入动态口令。')
    } catch (e) { deps.error.value = errorText(e) }
    finally { deps.acting.value = false }
  }

  const disableMfa = ref(false)
  // Esc 关闭 + Tab 焦点陷阱 + 打开聚焦 + 关闭后焦点返还。
  // X / 点遮罩 / 取消按钮统一走 closeMfa。
  const mfaBox = ref<HTMLElement | null>(null)
  const { close: closeMfa } = useModal(
    () => disableMfa.value, mfaBox,
    () => { disableMfa.value = false; mfaDisableError.value = '' },
  )
  const mfaDisableCode = ref('')
  /** MFA 关闭弹窗内的错误位：页面级 error 会被 .mask 挡住 */
  const mfaDisableError = ref('')

  async function doDisable() {
    const code = mfaDisableCode.value.trim()
    if (!code) return
    deps.error.value = ''
    mfaDisableError.value = ''
    deps.acting.value = true
    try {
      await api.post(API.auth.mfaDisable(), { code })
      mfaEnabled.value = false
      if (auth.me) auth.me.mfa_enabled = false
      toast('MFA 已关闭。')
      disableMfa.value = false
      mfaDisableCode.value = ''
    } catch (e) { mfaDisableError.value = errorText(e) }
    finally { deps.acting.value = false }
  }

  return {
    mfaEnrolling, mfaCode, mfaEnabled, disableMfa, mfaBox, closeMfa,
    mfaDisableCode, mfaDisableError, doEnroll, doVerify, doDisable,
    enableMfa, mfaEnrollPwd, mfaEnrollPwdErr, mfaEnrollErr, mfaEnrollBox,
    openEnroll, closeEnroll,
  }
}
