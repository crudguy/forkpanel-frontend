/**
 * 站点弹窗的「套用 WAF 策略模板」：打开弹窗时拉模板列表，选中即预填表单字段。
 *
 * 模板是 WAF 页维护的同一批数据（策略模板）；这里只预填、不直接下发——真正生效
 * 仍走弹窗底部「保存并应用」。模板覆盖 WAF 页每行的全部配置项（051）：档位 /
 * 限速 / 连接数 / 方法白名单 / 路径限速 / 空闲超时 / IP 名单；唯一不随模板的是
 * 观察模式，按 WAF 页套用同口径置回 false（模板不描述调试意图）。
 */
import { ref, type Ref } from 'vue'
import { api } from '@/api/client'
import { API } from '@/api/endpoints'
import type { WafTemplate } from '@/api/types'
import { formWafFromTemplate } from '@/composables/siteWaf'
import type { SiteForm } from '@/composables/siteFormModel'

export function useSiteWafTemplate(deps: {
  form: Ref<SiteForm>
  onFieldChanged?: (key: string) => void
}) {
  const { form, onFieldChanged } = deps
  const wafTpls = ref<WafTemplate[]>([])

  /** 每次打开弹窗拉一次：模板可能在 WAF 页被新建/改名/删除。失败只降级隐藏选择器。 */
  async function loadWafTpls() {
    try {
      wafTpls.value = (await api.get<WafTemplate[]>(API.waf.templates.list())) ?? []
    } catch (e) {
      wafTpls.value = []
      // 降级保留：模板只是预填捷径，拉不到时表单本身仍可手动配置，不影响保存。
      console.warn('[panel] WAF 策略模板加载失败，站点弹窗将不显示模板选择：', e)
    }
  }

  /** 选中即预填（覆盖档位/限速/并发/IP 名单并开启 WAF），随后选择框回到占位项。 */
  function pickWafTpl(e: Event) {
    const sel = e.target as HTMLSelectElement
    const id = Number(sel.value)
    sel.value = '0'
    const t = wafTpls.value.find(x => x.id === id)
    if (!t) return
    Object.assign(form.value, formWafFromTemplate(t))
    for (const k of [
      'wafProfile', 'wafRate', 'wafBurst', 'wafConnMax', 'wafConnIdle', 'wafUriRules', 'wafMethods',
    ]) onFieldChanged?.(k)
  }

  return { wafTpls, loadWafTpls, pickWafTpl }
}
