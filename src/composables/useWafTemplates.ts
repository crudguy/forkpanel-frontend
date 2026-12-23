/**
 * WAF 策略模板的「新建 / 编辑 / 删除 / 套用到站点」（从 WafView.vue 抽离）。
 *
 * 一组动作共用同一批状态：编辑弹窗、删除确认、套用弹窗，以及页面级错误条。
 * 与 useBackupPlans 同款边界——视图持有要 v-model 的表单 ref，composable 提供
 * 开合与提交动作；`assertFresh` / `reload` 由视图注入，避免 composable 直接碰
 * 列表状态（那是 useWafSites 的职责）。
 */
import { computed, ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import type { Site, WafTemplate } from '@/api/types'
import { applyTemplateBody, validateUriRulesInput } from '@/composables/siteWaf'
import { useModal } from '@/composables/useModal'
import { toast } from '@/composables/useToast'
import {
  emptyTplForm, tplFormOf, tplFormToBody, tplNameError, type TplForm,
} from '@/composables/wafTemplateModel'

export interface WafTemplatesDeps {
  /** 套用弹窗的候选站点（默认全选）与目标列表 */
  sites: Ref<Site[]>
  /** 套用按钮的门控：web 能力 AND site.manage 权限 */
  canApply: Ref<boolean>
  /** 页面级错误条：删除 / 套用失败写这里（弹窗自己的错误走 tplError） */
  error: Ref<string>
  /** 提交前重拉站点现值做基线比对；与逐站应用共用同一条路径 */
  assertFresh: (targets: Site[]) => Promise<boolean>
  /** 写成功后重拉站点与模板 */
  reload: () => Promise<void>
}

export function useWafTemplates(deps: WafTemplatesDeps) {
  const { sites, canApply, error, assertFresh, reload } = deps

  const tplModalOpen = ref(false)
  const editingTplId = ref<number | null>(null)
  const tplForm = ref<TplForm>(emptyTplForm())
  const tplSaving = ref(false)
  const tplError = ref('')
  /** 模板名校验错误：显示在名称输入框下方；tplError 只留给服务端错误。 */
  const tplNameErr = ref('')

  // 弹窗统一行为：Esc + Tab 焦点陷阱 + 打开聚焦 + 关闭后焦点返还。
  // X / 遮罩 / 取消 / 保存成功都走同一个出口，离场动画与焦点返还才一致。
  const tplBox = ref<HTMLElement | null>(null)
  const { close: closeTpl } = useModal(() => tplModalOpen.value, tplBox, () => { tplModalOpen.value = false })

  function openCreateTpl() {
    editingTplId.value = null
    tplForm.value = emptyTplForm()
    tplError.value = ''; tplNameErr.value = ''
    tplModalOpen.value = true
  }
  function openEditTpl(t: WafTemplate) {
    editingTplId.value = t.id
    tplForm.value = tplFormOf(t)
    tplError.value = ''; tplNameErr.value = ''
    tplModalOpen.value = true
  }

  /** 保存模板。PATCH 是**全量替换**语义，故每次都送全字段（缺省会被后端清成默认）。 */
  async function saveTpl() {
    const nameErr = tplNameError(tplForm.value.name)
    if (nameErr) { tplNameErr.value = nameErr; return }
    tplNameErr.value = ''
    // 路径规则先做即时校验：与站点 WAF 页共用同一判据，避免只把 400 甩到顶部错误条
    const uriErr = validateUriRulesInput(tplForm.value.uriRules ?? [])
    if (uriErr) { tplError.value = uriErr; return }
    const body = tplFormToBody(tplForm.value)
    tplSaving.value = true; tplError.value = ''
    try {
      if (editingTplId.value == null) await api.post(API.waf.templates.create(), body)
      else await api.patch(API.waf.templates.update(editingTplId.value), body)
      closeTpl()
      await reload()
      toast(editingTplId.value == null ? '已新建模板' : '已保存模板')
    } catch (e) {
      tplError.value = errorText(e)
    } finally { tplSaving.value = false }
  }

  const delTpl = ref<WafTemplate | null>(null)
  async function doDelTpl() {
    const t = delTpl.value
    delTpl.value = null
    if (!t) return
    try {
      await api.del(API.waf.templates.remove(t.id))
      await reload()
      toast(`已删除模板 ${t.name}`)
    } catch (e) { error.value = errorText(e) }
  }

  // 套用模板到站点
  const applyTpl = ref<WafTemplate | null>(null)
  const applyPicks = ref<Set<number>>(new Set())
  const applyBusy = ref(false)

  // 套用模板弹窗同样接入统一弹窗行为（X / 遮罩 / 取消 / 套用成功共用出口）。
  const applyBox = ref<HTMLElement | null>(null)
  const { close: closeApply } = useModal(() => !!applyTpl.value, applyBox, () => { applyTpl.value = null })
  /** 勾选中含已停用站点 → 配置只入库、不下发，如实提示 */
  const applyHasDisabled = computed(() =>
    sites.value.some(s => applyPicks.value.has(s.id) && !s.enabled))

  function openApplyTpl(t: WafTemplate) {
    applyTpl.value = t
    applyPicks.value = new Set(sites.value.map(s => s.id))
  }
  function togglePick(id: number) {
    const next = new Set(applyPicks.value)
    if (next.has(id)) next.delete(id); else next.add(id)
    applyPicks.value = next
  }
  async function doApplyTpl() {
    const t = applyTpl.value; if (!t) return
    // 只读账号：按钮已置灰，这里再兜一道，防止程序化调用绕过
    if (!canApply.value) return
    const targets = sites.value.filter(s => applyPicks.value.has(s.id))
    if (!await assertFresh(targets)) return
    applyBusy.value = true
    let ok = 0; let failMsg = ''
    try {
      for (const s of targets) {
        try { await api.post(API.sites.apply(), applyTemplateBody(s, t)); ok++ }
        catch (e) { failMsg = `${s.name}：${errorText(e)}`; break }  // 一个失败即停
      }
      if (ok) { toast(`已将「${t.name}」套用到 ${ok} 个站点`); closeApply(); await reload() }
      if (failMsg) error.value = `套用失败于 ${failMsg}`
    } finally { applyBusy.value = false }
  }

  return {
    tplModalOpen, editingTplId, tplForm, tplSaving, tplError, tplNameErr, tplBox,
    closeTpl, openCreateTpl, openEditTpl, saveTpl,
    delTpl, doDelTpl,
    applyTpl, applyPicks, applyBusy, applyBox, closeApply, applyHasDisabled,
    openApplyTpl, togglePick, doApplyTpl,
  }
}
