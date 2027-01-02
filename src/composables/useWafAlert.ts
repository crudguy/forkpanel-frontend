/**
 * WAF 拦截告警配置（从 WafView 抽离）。
 *
 * 默认值必须与后端 `waf/alert` 的默认一致：先渲染再拉取，若默认值不同，页面会在
 * 拉取前一闪而过地显示错误配置（用户正好截图就是事故）。保存只提交这三个字段，
 * 不把整个响应对象回抛（避免把只读字段写回后端）。
 */
import { ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { toast } from '@/composables/useToast'

export interface AlertCfg {
  enabled: boolean
  threshold: number
  window_min: number
}

export const ALERT_DEFAULTS: AlertCfg = { enabled: true, threshold: 50, window_min: 5 }

export function useWafAlert() {
  const cfg = ref<AlertCfg>({ ...ALERT_DEFAULTS })
  const loading = ref(false)
  const saving = ref(false)
  const error = ref('')

  async function loadAlert() {
    loading.value = true; error.value = ''
    try {
      cfg.value = await api.get<AlertCfg>(API.waf.alert.get())
    } catch (e) { error.value = errorText(e) }
    finally { loading.value = false }
  }

  async function saveAlert() {
    saving.value = true; error.value = ''
    try {
      await api.put(API.waf.alert.put(), {
        enabled: cfg.value.enabled,
        threshold: cfg.value.threshold,
        window_min: cfg.value.window_min,
      })
      toast('告警配置已保存')
    } catch (e) { error.value = errorText(e) }
    finally { saving.value = false }
  }

  return { cfg, loading, saving, error, loadAlert, saveAlert }
}
