/**
 * 服务详情的「配置」页签：单元文件 / drop-in 编辑（从 ServiceDetailView 抽离）。
 *
 * 两种写入目标（后端 ConfigTarget）：
 *  - unit：单元文件本体。位于 /lib、/usr/lib 的发行版文件**会被包升级覆盖**。
 *  - dropin：/etc/systemd/system/<unit>.d/override.conf，与单元文件合并生效、
 *    不被包升级覆盖——systemd 官方推荐做法，界面上标为「推荐」。
 * 防呆：默认写入目标就是 drop-in（最安全）；单元文件仅在「该单元本就在 /etc」
 * 或用户明确要改本体时才用，且保存非可写的单元文件要二次确认。
 *
 * 序号守卫：快速切 unit/drop-in 时丢弃旧响应，避免 A 的配置覆盖 B。
 */
import { ref, watch, type Ref } from 'vue'
import { api, errorText, isUnsupported } from '@/api/client'
import { API } from '@/api/endpoints'
import type { ServiceConfig } from '@/api/types'

export type CfgTarget = 'unit' | 'dropin'

/** 新 drop-in 文件（尚不存在）预填的起步模板：只写要改的键，列表型指令默认追加（替换先空值）。 */
export const DROPIN_TEMPLATE = `# 在此覆盖/补充厂商单元的配置（文件在 /etc，软件升级不会被覆盖）
# 只写你要改的键，其余继承主单元文件；需要哪个段就写哪个段头（如 [Service]）。
# 列表型指令（ExecStart= 等）默认是“追加”，要替换先写一次空值再赋值，例如：
#   ExecStart=
#   ExecStart=/your/path
[Service]

`

/** 新 drop-in 且文件不存在时预填模板，否则用后端返回的内容。抽成纯函数便于单测。 */
export function initialDraft(target: CfgTarget, exists: boolean, content: string): string {
  return target === 'dropin' && !exists ? DROPIN_TEMPLATE : content
}

export interface ServiceConfigDeps {
  /** 当前 unit（路由参数） */
  unit: Ref<string>
  /** 当前页签（切到 config 才加载） */
  tab: Ref<'log' | 'config'>
  /** 保存后若要求重启，刷新服务信息（视图注入，避免循环依赖） */
  reloadSvc: () => Promise<void>
}

export function useServiceConfig(deps: ServiceConfigDeps) {
  const cfgTarget = ref<CfgTarget>('dropin')
  const cfg = ref<ServiceConfig | null>(null)
  const cfgDraft = ref('')
  const cfgLoading = ref(false)
  const cfgError = ref('')
  const cfgSaving = ref(false)
  const cfgRestart = ref(false)
  const cfgSaved = ref(false)
  const confirmUnitEdit = ref(false)

  let cfgSeq = 0

  async function loadConfig() {
    const seq = ++cfgSeq
    const target = cfgTarget.value
    const unitName = deps.unit.value
    cfgLoading.value = true; cfgError.value = ''; cfg.value = null; cfgSaved.value = false
    try {
      const r = await api.get<ServiceConfig>(API.services.config(unitName), { params: { target } })
      if (seq !== cfgSeq || deps.unit.value !== unitName) return
      cfg.value = r
      cfgDraft.value = initialDraft(target, r.exists, r.content)
    } catch (e) {
      if (seq !== cfgSeq || deps.unit.value !== unitName) return
      cfgError.value = isUnsupported(e) ? '当前环境不支持在线编辑配置' : errorText(e)
    } finally { if (seq === cfgSeq) cfgLoading.value = false }
  }

  function openConfigTab() {
    deps.tab.value = 'config'
    if (!cfg.value) void loadConfig()
  }

  // 切写入目标时若在配置签（重新加载），否则等进签时再加载
  watch(cfgTarget, () => { if (deps.tab.value === 'config') void loadConfig() })

  /** 保存前二次确认：直接编辑 /lib、/usr/lib 的发行版单元文件，升级会被覆盖。 */
  async function saveConfig() {
    if (!cfg.value) return
    if (cfgTarget.value === 'unit' && !cfg.value.writable) {
      confirmUnitEdit.value = true
      return
    }
    await doSaveConfig()
  }

  async function doSaveConfig() {
    if (!cfg.value) return
    cfgSaving.value = true; cfgError.value = ''; cfgSaved.value = false
    try {
      await api.put(API.services.configUpdate(deps.unit.value), {
        content: cfgDraft.value,
        restart: cfgRestart.value,
        target: cfgTarget.value,
      })
      // 标记必须放在重载之后：loadConfig 开头会把 cfgSaved 重置为 false，
      // 顺序颠倒则「已保存」徽标永远不会出现（拆模块时由单测暴露的既有 bug）。
      await loadConfig()
      cfgSaved.value = true
      if (cfgRestart.value) await deps.reloadSvc()
    } catch (e) { cfgError.value = errorText(e) }
    finally { cfgSaving.value = false }
  }

  /** 换 unit 时清掉配置态，避免带着上一个服务的配置内容进入新服务。 */
  function resetForUnitChange() { cfgSeq++; cfg.value = null }

  return {
    cfgTarget, cfg, cfgDraft, cfgLoading, cfgError, cfgSaving, cfgRestart, cfgSaved, confirmUnitEdit,
    loadConfig, openConfigTab, saveConfig, doSaveConfig, resetForUnitChange,
  }
}
