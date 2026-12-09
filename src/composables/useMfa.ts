/**
 * 安全中心「两步验证（MFA / TOTP）」分区（从 SecurityView 抽离）。
 *
 * 三个刻意的选择：
 *  1. `mfaEnabled` 初值取 `/auth/me` 权威下发（审计 F8）。此前初值恒 false
 *     且挂载时无查询，已启用 MFA 的用户刷新后显示「未启用」；
 *     更不能靠「重复 enroll 的 400 文案含已启用」反推——后端改文案即失效。
 *  2. 关闭 MFA 要出示**第二因子**（动态口令/恢复码）——那是真实凭据而非确认词，
 *     所以用专用输入弹窗，不走 ConfirmDialog 的确认词模式。
 *  3. 关闭弹窗内的错误必须留在弹窗里：页面级 error 会被 .mask 挡住。
 */
import { ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { toast } from '@/composables/useToast'
import { useModal } from '@/composables/useModal'

export interface MfaEnroll { secret: string; otpauth_uri: string; recovery_codes: string[] }

export interface MfaDeps {
  /** 全页共享的动作锁 */
  acting: Ref<boolean>
  /** 页面级错误位（enroll / verify 用；关闭弹窗另用局部错误位） */
  error: Ref<string>
}

export function useMfa(deps: MfaDeps) {
  const auth = useAuthStore()

  const mfaEnrolling = ref<MfaEnroll | null>(null)
  const mfaCode = ref('')
  const mfaEnabled = ref(auth.me?.mfa_enabled ?? false)

  async function doEnroll() {
    deps.error.value = ''
    deps.acting.value = true
    try {
      mfaEnrolling.value = await api.post<MfaEnroll>(API.auth.mfaEnroll())
      mfaCode.value = ''
    } catch (e) { deps.error.value = errorText(e) } finally { deps.acting.value = false }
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
  }
}
