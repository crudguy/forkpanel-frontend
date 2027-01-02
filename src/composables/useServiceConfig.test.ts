/**
 * 服务配置编辑（从 ServiceDetailView 抽离后单测）。
 *
 * 重点钉住：新 drop-in 的起步模板、非可写单元文件的二次确认、时序守卫。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), put: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
  isUnsupported: vi.fn(() => false),
}))
vi.mock('@/api/endpoints', () => ({
  API: { services: { config: (u: string) => `/services/${u}/config`, configUpdate: (u: string) => `/services/${u}/config` } },
}))

const { api, isUnsupported } = await import('@/api/client')
const {
  useServiceConfig, initialDraft, DROPIN_TEMPLATE,
} = await import('./useServiceConfig')

function make() {
  const unit = ref('nginx.service'), tab = ref<'log' | 'config'>('config')
  const reloadSvc = vi.fn().mockResolvedValue(undefined)
  return { ...useServiceConfig({ unit, tab, reloadSvc }), unit, tab, reloadSvc }
}

function deferred() {
  let resolve!: (v: unknown) => void
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

const cfgResp = (over: Record<string, unknown> = {}) => ({
  content: '原有配置', exists: true, writable: true, ...over,
})

beforeEach(() => { vi.clearAllMocks(); vi.mocked(api.get).mockResolvedValue(cfgResp()) })

describe('纯函数：起步模板', () => {
  it('新 drop-in 预填模板（含段头与列表型指令说明）', () => {
    const draft = initialDraft('dropin', false, '')
    expect(draft).toBe(DROPIN_TEMPLATE)
    expect(draft).toContain('[Service]')
    expect(draft).toContain('ExecStart=')
  })

  it('已有 drop-in 或 unit 目标用后端内容，不塞模板', () => {
    expect(initialDraft('dropin', true, '已有内容')).toBe('已有内容')
    expect(initialDraft('unit', false, '单元内容')).toBe('单元内容')
  })
})

describe('loadConfig：目标参数与时序守卫', () => {
  it('默认 dropin，按 target 拉配置', async () => {
    const m = make()
    await m.loadConfig()
    expect(api.get).toHaveBeenCalledWith('/services/nginx.service/config', { params: { target: 'dropin' } })
    expect(m.cfg.value!.content).toBe('原有配置')
    expect(m.cfgLoading.value).toBe(false)
  })

  it('新 drop-in 预填模板；已有则用后端内容', async () => {
    vi.mocked(api.get).mockResolvedValueOnce(cfgResp({ exists: false, content: '' }))
    const m = make()
    await m.loadConfig()
    expect(m.cfgDraft.value).toBe(DROPIN_TEMPLATE)
  })

  it('切目标后旧响应不得覆盖新目标', async () => {
    const slow = deferred()
    vi.mocked(api.get).mockImplementation(async () => slow.promise as never)
    const m = make()
    const p1 = m.loadConfig()  // dropin（慢）
    m.cfgTarget.value = 'unit'
    const p2 = m.loadConfig()  // unit（也慢，但序号新）
    // 让第二个先返回
    const calls = vi.mocked(api.get).mock.calls
    expect(calls[1][1]).toEqual({ params: { target: 'unit' } })
    slow.resolve(cfgResp({ content: 'unit-config' }))
    await p1; await p2
    // 两次都写同一 cfg，最后一次（序号最新）胜出；旧的先到不能覆盖新的
    expect(m.cfg.value!.content).toBe('unit-config')
  })

  it('换 unit 时 resetForUnitChange 清掉配置态', async () => {
    const m = make()
    await m.loadConfig()
    expect(m.cfg.value).not.toBeNull()
    m.resetForUnitChange()
    expect(m.cfg.value).toBeNull()
  })

  it('不支持在线编辑给专门文案', async () => {
    vi.mocked(isUnsupported).mockReturnValue(true)
    vi.mocked(api.get).mockRejectedValue(new Error('501'))
    const m = make()
    await m.loadConfig()
    expect(m.cfgError.value).toBe('当前环境不支持在线编辑配置')
  })
})

describe('saveConfig：二次确认与重启回填', () => {
  it('非可写 unit 目标：先弹二次确认，不发 PUT', async () => {
    vi.mocked(api.get).mockResolvedValue(cfgResp({ writable: false }))
    const m = make()
    await m.loadConfig()
    m.cfgTarget.value = 'unit'
    await m.saveConfig()
    expect(m.confirmUnitEdit.value).toBe(true)
    expect(api.put).not.toHaveBeenCalled()
  })

  it('可写目标直接保存，带 content/restart/target', async () => {
    vi.mocked(api.put).mockResolvedValue(undefined)
    const m = make()
    await m.loadConfig()
    m.cfgDraft.value = '新配置'; m.cfgRestart.value = true
    await m.doSaveConfig()
    expect(api.put).toHaveBeenCalledWith('/services/nginx.service/config', {
      content: '新配置', restart: true, target: 'dropin',
    })
    expect(m.cfgSaved.value).toBe(true)
    expect(m.reloadSvc).toHaveBeenCalled()
  })

  it('不勾重启则不刷新服务信息', async () => {
    vi.mocked(api.put).mockResolvedValue(undefined)
    const m = make()
    await m.loadConfig()
    await m.doSaveConfig()
    expect(m.reloadSvc).not.toHaveBeenCalled()
  })
})
