/**
 * 设置页「面板维护」里的 ACME 管理员邮箱（服务器级，只收一次）。
 *
 * 所有证书签发入口（站点 SSL、公网访问向导、CLI expose --acme）都读
 * `settings` 表 `acme.email`，不再逐站索要邮箱；**邮箱选填**（留空=不登记邮箱，
 * 照常签发，只是收不到到期提醒）；留空保存即清除。
 */
import { ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import type { SettingsReport } from '@/api/types'
import { toast } from '@/composables/useToast'

export function useAcmeSettings(deps: { report: Ref<SettingsReport | null> }) {
  const acmeEmail = ref('')
  const acmeEmailSaving = ref(false)
  const acmeEmailErr = ref('')

  function applyFromReport() {
    acmeEmail.value = deps.report.value?.acme_email ?? ''
  }

  async function saveAcmeEmail() {
    if (acmeEmailSaving.value) return
    acmeEmailSaving.value = true
    acmeEmailErr.value = ''
    try {
      deps.report.value = await api.patch<SettingsReport>(API.settings.patch(), {
        settings: { 'acme.email': acmeEmail.value.trim() || null },
      })
      applyFromReport()
      toast('ACME 管理员邮箱已保存')
    } catch (e) {
      acmeEmailErr.value = errorText(e)
    } finally {
      acmeEmailSaving.value = false
    }
  }

  return { acmeEmail, acmeEmailSaving, acmeEmailErr, applyFromReport, saveAcmeEmail }
}
