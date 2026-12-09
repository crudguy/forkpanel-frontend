/**
 * WAF 拦截告警配置（从 WafView 抽离）。
 *
 * 默认值要与后端一致（拉取前会先渲染）；保存只提交三个可写字段，不能把只读字段回抛。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), put: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn(), toastError: vi.fn() }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useWafAlert, ALERT_DEFAULTS } = await import('./useWafAlert')
const { API } = await import('@/api/endpoints')

beforeEach(() => { vi.clearAllMocks() })

describe('useWafAlert', () => {
  it('默认值与后端一致，且每次创建是新对象（不共享可变状态）', () => {
    const a = useWafAlert()
    a.cfg.value.threshold = 999
    expect(useWafAlert().cfg.value).toEqual(ALERT_DEFAULTS)
  })

  it('loadAlert 覆盖配置；失败时错误可见且不炸', async () => {
    vi.mocked(api.get).mockResolvedValue({ enabled: false, threshold: 10, window_min: 2 })
    const a = useWafAlert()
    await a.loadAlert()
    expect(api.get).toHaveBeenCalledWith(API.waf.alert.get())
    expect(a.cfg.value).toEqual({ enabled: false, threshold: 10, window_min: 2 })

    vi.mocked(api.get).mockRejectedValue(new Error('boom'))
    await a.loadAlert()
    expect(a.error.value).toBe('boom')
    expect(a.loading.value).toBe(false)
  })

  it('saveAlert 只提交三个可写字段并提示成功', async () => {
    vi.mocked(api.put).mockResolvedValue({})
    const a = useWafAlert()
    a.cfg.value = { enabled: true, threshold: 30, window_min: 5 }
    await a.saveAlert()
    expect(api.put).toHaveBeenCalledWith(API.waf.alert.put(), {
      enabled: true, threshold: 30, window_min: 5,
    })
    expect(toast).toHaveBeenCalledWith('告警配置已保存')
    expect(a.saving.value).toBe(false)
  })

  it('保存失败：错误可见且 saving 复位（按钮不能永久“保存中”）', async () => {
    vi.mocked(api.put).mockRejectedValue(new Error('no perm'))
    const a = useWafAlert()
    await a.saveAlert()
    expect(a.error.value).toBe('no perm')
    expect(a.saving.value).toBe(false)
  })
})
