/**
 * 设置页「AI 接入」分区（从 SettingsView 抽离）。
 *
 * F-02① 的三条硬约束（后端 `ci/check_llm_test_tightening.py` 指向本文件）：
 *  1. **测试连接锁已保存的 Endpoint**：比较基准是 `savedLlmEndpoint` 快照，
 *     不是输入框自身——否则「临时改 Endpoint 再点测试」就会把密钥发到任意主机；
 *  2. 快照必须在「加载」与「保存」两处都更新：只更新一处，刚保存完点测试
 *     会被自己的前端误拦（或反过来放行未保存的新 Endpoint）；
 *  3. 前端提前拦（`llmTestBlockReason`）只是把后端硬拒绝翻译成可操作提示，
 *     不是安全边界——真正的校验在后端 `resolve_probe_endpoint`。
 *
 * 密钥框留空 = 保持不变；后端回退库里已存密钥（Endpoint 已锁，无外带风险）。
 */
import { ref, computed, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import type { SettingsReport, LlmTestResult } from '@/api/types'
import { toast } from '@/composables/useToast'
import { llmTestBlockReason } from '@/utils/llmTestGate'

export interface LlmSettingsDeps {
  /** 页面持有的设置报告（load 时写入；save 后用 PATCH 返回值替换） */
  report: Ref<SettingsReport | null>
  /** 页面级表单错误位（与加载失败共用） */
  formError: Ref<string>
}

export function useLlmSettings(deps: LlmSettingsDeps) {
  const llmEndpoint = ref('')
  const llmModel = ref('')
  const llmKey = ref('')            // 留空 = 保持不变；输入 = 覆盖
  // P0-2：叙事层独立开关。缺省关——外发第三方端点必须显式同意，
  // 不搞「配齐三键就自动外发」。关时后端 llm_config() 直接 None。
  const llmNarrative = ref(false)
  // chat 系统上下文开关。缺省关——自由对话默认不把任何系统数据带出本机。
  const llmChatContext = ref(false)
  const showKey = ref(false)
  const saving = ref(false)
  /** 「后端已保存的 Endpoint」快照：测试连接的比较基准，不能取输入框自身 */
  const savedLlmEndpoint = ref('')
  const testing = ref(false)
  const testResult = ref<LlmTestResult | null>(null)

  /* 两个开关的说明气泡文案。
   * 披露正文由后端 NARRATIVE_NOTE / CHAT_CONTEXT_NOTE 单一维护、原样透传——
   * 前端不改写，杜绝「文档说已脱敏、代码没脱敏」的漂移；前端只补一句状态摘要。 */
  const narrativeTip = computed(() => [
    '关闭（默认）时仅内置规则诊断，不外发任何数据。',
    deps.report.value?.runtime.narrative_note ?? '',
  ].filter(Boolean).join('\n\n'))
  const chatContextTip = computed(() => [
    '开启后，自由输入的问题也会结合本机实况（脱敏）作答；默认关。',
    deps.report.value?.runtime.chat_context_note ?? '',
  ].filter(Boolean).join('\n\n'))

  /** GET 回来后回填表单，并刷新「已保存 Endpoint」快照（第 1 处更新） */
  function applyFromReport() {
    const rt = deps.report.value?.runtime
    llmEndpoint.value = rt?.endpoint ?? ''
    savedLlmEndpoint.value = rt?.endpoint ?? ''
    llmModel.value = rt?.model ?? ''
    llmNarrative.value = rt?.narrative ?? false
    llmChatContext.value = rt?.chat_context ?? false
  }

  async function save() {
    if (saving.value) return
    saving.value = true
    deps.formError.value = ''
    try {
      // narrative 是布尔，其余三键是 string|null——类型如实反映后端白名单
      const patch: Record<string, string | boolean | null> = {
        'assistant.llm_endpoint': llmEndpoint.value.trim() || null,
        'assistant.llm_model': llmModel.value.trim() || null,
        'assistant.llm_narrative': llmNarrative.value,
        'assistant.llm_chat_context': llmChatContext.value,
      }
      if (llmKey.value.trim()) patch['assistant.llm_api_key'] = llmKey.value.trim()
      const r = await api.patch<SettingsReport>(API.settings.patch(), { settings: patch })
      deps.report.value = r
      // 保存后基准要跟着更新（第 2 处更新），否则刚保存完点测试会被自己误拦
      savedLlmEndpoint.value = r.runtime.endpoint ?? ''
      llmKey.value = ''
      toast('设置已保存并即时生效')
    } catch (e) {
      deps.formError.value = errorText(e)
    } finally { saving.value = false }
  }

  async function clearKey() {
    if (saving.value) return
    saving.value = true
    deps.formError.value = ''
    try {
      deps.report.value = await api.patch<SettingsReport>(API.settings.patch(), {
        settings: { 'assistant.llm_api_key': null },
      })
      llmKey.value = ''
      toast('API 密钥已清除')
    } catch (e) {
      deps.formError.value = errorText(e)
    } finally { saving.value = false }
  }

  async function testConn() {
    if (testing.value) return
    // 后端会硬拒绝「临时改 Endpoint」，这里提前给出可操作的提示
    const block = llmTestBlockReason(savedLlmEndpoint.value, llmEndpoint.value)
    if (block) {
      deps.formError.value = block
      return
    }
    testing.value = true
    deps.formError.value = ''
    testResult.value = null
    try {
      testResult.value = await api.post<LlmTestResult>(API.settings.llmTest(), {
        endpoint: llmEndpoint.value.trim() || undefined,
        model: llmModel.value.trim() || undefined,
        api_key: llmKey.value.trim() || undefined,
      })
    } catch (e) {
      // 400（未配置 / URL 非法）走这里；探测失败是 ok:false 而非异常
      deps.formError.value = errorText(e)
    } finally {
      testing.value = false
    }
  }

  return {
    llmEndpoint, llmModel, llmKey, llmNarrative, llmChatContext, showKey,
    saving, savedLlmEndpoint, testing, testResult, narrativeTip, chatContextTip,
    applyFromReport, save, clearKey, testConn,
  }
}
