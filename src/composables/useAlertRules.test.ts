/**
 * 外部告警事件规则分区（从 SettingsView 抽离后单测）。
 *
 * 重点：未配置通道时保存必须被拦（后端也会拒，不能让用户以为「改了就生效」）、
 * GET 失败只在卡片内提示。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), put: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
}))
vi.mock('@/api/endpoints', () => ({
  API: { system: { alertRules: () => '/system/alert-rules' } },
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useAlertRules } = await import('./useAlertRules')

const rules = [
  { event: 'login_failed', enabled: true, window_secs: 300 },
  { event: 'upgrade_failed', enabled: true, window_secs: 300 },
]

beforeEach(() => { vi.clearAllMocks() })

describe('loadAlertRules', () => {
  it('回填 configured 与规则', async () => {
    vi.mocked(api.get).mockResolvedValue({ configured: true, rules })
    const m = useAlertRules()
    await m.loadAlertRules()
    expect(m.alertRulesConfigured.value).toBe(true)
    expect(m.alertRules.value).toHaveLength(2)
    expect(m.alertRulesLoading.value).toBe(false)
  })

  it('GET 失败只在卡片内提示，不伪造规则行', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('500'))
    const m = useAlertRules()
    await m.loadAlertRules()
    expect(m.alertRulesErr.value).toBe('E:Error: 500')
    expect(m.alertRules.value).toEqual([])
  })
})

describe('saveAlertRules', () => {
  it('未配置通道：保存被拦，不发 PUT', async () => {
    vi.mocked(api.get).mockResolvedValue({ configured: false, rules })
    const m = useAlertRules()
    await m.loadAlertRules()
    await m.saveAlertRules()
    expect(api.put).not.toHaveBeenCalled()
  })

  it('已配置：PUT 完整规则并用返回值回填', async () => {
    vi.mocked(api.get).mockResolvedValue({ configured: true, rules })
    vi.mocked(api.put).mockResolvedValue({ rules: [{ ...rules[0], enabled: false }] })
    const m = useAlertRules()
    await m.loadAlertRules()
    m.alertRules.value = [{ ...rules[0], enabled: false }] as never
    await m.saveAlertRules()
    expect(api.put).toHaveBeenCalledWith('/system/alert-rules', {
      rules: [{ ...rules[0], enabled: false }],
    })
    expect(toast).toHaveBeenCalledWith('告警规则已保存')
    expect(m.alertRulesSaving.value).toBe(false)
  })

  it('保存失败：错误留在卡片内，动作锁复位', async () => {
    vi.mocked(api.get).mockResolvedValue({ configured: true, rules })
    vi.mocked(api.put).mockRejectedValue(new Error('403'))
    const m = useAlertRules()
    await m.loadAlertRules()
    await m.saveAlertRules()
    expect(m.alertRulesErr.value).toBe('E:Error: 403')
    expect(m.alertRulesSaving.value).toBe(false)
  })
})
