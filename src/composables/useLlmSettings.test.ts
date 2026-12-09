/**
 * AI 接入分区（从 SettingsView 抽离后单测）。
 *
 * F-02① 的核心：测试连接的比较基准是「已保存 Endpoint 快照」。
 * 这里钉住三件事：临时改 Endpoint 会被拦、快照在加载与保存两处都更新、
 * 保存载荷不夹带空密钥。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
}))
vi.mock('@/api/endpoints', () => ({
  API: {
    settings: {
      patch: () => '/settings', llmTest: () => '/settings/llm/test',
    },
  },
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))

const { api } = await import('@/api/client')
const { useLlmSettings } = await import('./useLlmSettings')

const report = (rt: Record<string, unknown> = {}) => ({
  runtime: {
    endpoint: 'https://saved.example/v1', model: 'saved-model',
    narrative: false, chat_context: false, api_key_set: true,
    narrative_note: '后端说明', chat_context_note: '后端说明2',
    ...rt,
  },
  deployment: { installation: null },
}) as never

function make(initial: Record<string, unknown> = {}) {
  const rep = ref(report(initial))
  const formError = ref('')
  return { ...useLlmSettings({ report: rep, formError }), report: rep, formError }
}

beforeEach(() => { vi.clearAllMocks() })

describe('applyFromReport：回填与快照', () => {
  it('GET 回来后回填四键，并把 Endpoint 存成比较基准', () => {
    const m = make()
    m.applyFromReport()
    expect(m.llmEndpoint.value).toBe('https://saved.example/v1')
    expect(m.llmModel.value).toBe('saved-model')
    expect(m.savedLlmEndpoint.value).toBe('https://saved.example/v1')
  })

  it('后端字段缺失时按空/关处理，不伪造值', () => {
    const rep = ref({ runtime: {}, deployment: {} } as never)
    const m = useLlmSettings({ report: rep, formError: ref('') })
    m.applyFromReport()
    expect(m.llmEndpoint.value).toBe('')
    expect(m.llmNarrative.value).toBe(false)
    expect(m.savedLlmEndpoint.value).toBe('')
  })
})

describe('testConn：Endpoint 锁定', () => {
  it('输入框改了 Endpoint 就拦下，不发请求', async () => {
    const m = make()
    m.applyFromReport()
    m.llmEndpoint.value = 'https://attacker.example/v1'
    await m.testConn()
    expect(api.post).not.toHaveBeenCalled()
    expect(m.formError.value).toContain('保存')
    expect(m.testing.value).toBe(false)
  })

  it('Endpoint 未改时按 trim 后的值发请求', async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true, detail: '正常' })
    const m = make()
    m.applyFromReport()
    m.llmEndpoint.value = '  https://saved.example/v1  '
    m.llmKey.value = ' sk-1 '
    await m.testConn()
    expect(api.post).toHaveBeenCalledWith('/settings/llm/test', {
      endpoint: 'https://saved.example/v1',
      model: 'saved-model',
      api_key: 'sk-1',
    })
    expect(m.testResult.value).toEqual({ ok: true, detail: '正常' })
  })

  it('异常进页面错误位，不把结果卡假装成功', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('400'))
    const m = make()
    m.applyFromReport()
    await m.testConn()
    expect(m.formError.value).toBe('E:Error: 400')
    expect(m.testResult.value).toBeNull()
  })
})

describe('save / clearKey', () => {
  it('密钥框留空时不发 api_key 字段（留空 = 保持不变）', async () => {
    vi.mocked(api.patch).mockResolvedValue(report({ endpoint: 'https://saved.example/v1' }))
    const m = make()
    m.applyFromReport()
    await m.save()
    const payload = vi.mocked(api.patch).mock.calls[0][1] as { settings: Record<string, unknown> }
    expect('assistant.llm_api_key' in payload.settings).toBe(false)
    expect(payload.settings['assistant.llm_endpoint']).toBe('https://saved.example/v1')
  })

  it('保存后快照跟着更新（否则刚存完点测试会被自己误拦）', async () => {
    vi.mocked(api.patch).mockResolvedValue(report({ endpoint: 'https://new.example/v1' }))
    const m = make()
    m.applyFromReport()
    m.llmEndpoint.value = 'https://new.example/v1'
    await m.save()
    expect(m.savedLlmEndpoint.value).toBe('https://new.example/v1')
    // 紧接着点测试：不应被拦
    vi.mocked(api.post).mockResolvedValue({ ok: true, detail: 'ok' })
    await m.testConn()
    expect(api.post).toHaveBeenCalled()
  })

  it('清除密钥发 null，并清空输入框', async () => {
    vi.mocked(api.patch).mockResolvedValue(report())
    const m = make()
    m.llmKey.value = 'sk-x'
    await m.clearKey()
    expect(api.patch).toHaveBeenCalledWith('/settings', {
      settings: { 'assistant.llm_api_key': null },
    })
    expect(m.llmKey.value).toBe('')
  })

  it('保存失败只写错误位，动作锁复位', async () => {
    vi.mocked(api.patch).mockRejectedValue(new Error('403'))
    const m = make()
    await m.save()
    expect(m.formError.value).toBe('E:Error: 403')
    expect(m.saving.value).toBe(false)
  })
})
