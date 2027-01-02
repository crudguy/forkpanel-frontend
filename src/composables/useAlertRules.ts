/**
 * 设置页「外部告警事件规则」分区（G8，从 SettingsView 抽离，2026-12-09）。
 *
 * 规则与 webhook 地址同目录存文件。未配置通道时 GET 仍回默认规则，
 * 但 `configured=false`：此时保存按钮禁用、后端 PUT 也会拒绝——
 * 不给用户「改了就生效」的错觉。
 * GET 失败只在卡片内提示（`alertRulesErr`），不打红整页。
 */
import { ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import type { AlertRule, AlertRulesResp } from '@/api/types'
import { toast } from '@/composables/useToast'

export function useAlertRules() {
  const alertRules = ref<AlertRule[]>([])
  const alertRulesConfigured = ref(false)
  const alertRulesLoading = ref(false)
  const alertRulesSaving = ref(false)
  const alertRulesErr = ref('')

  async function loadAlertRules() {
    alertRulesLoading.value = true
    alertRulesErr.value = ''
    try {
      const r = await api.get<AlertRulesResp>(API.system.alertRules())
      alertRulesConfigured.value = r.configured
      alertRules.value = r.rules ?? []
    } catch (e) {
      alertRulesErr.value = errorText(e)
    } finally {
      alertRulesLoading.value = false
    }
  }

  async function saveAlertRules() {
    if (!alertRulesConfigured.value || alertRulesSaving.value) return
    alertRulesSaving.value = true
    alertRulesErr.value = ''
    try {
      const r = await api.put<{ rules: AlertRule[] }>(API.system.alertRules(), { rules: alertRules.value })
      alertRules.value = r.rules ?? alertRules.value
      toast('告警规则已保存')
    } catch (e) {
      alertRulesErr.value = errorText(e)
    } finally {
      alertRulesSaving.value = false
    }
  }

  return {
    alertRules, alertRulesConfigured, alertRulesLoading, alertRulesSaving, alertRulesErr,
    loadAlertRules, saveAlertRules,
  }
}
