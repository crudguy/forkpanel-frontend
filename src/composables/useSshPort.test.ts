/**
 * SSH 端口分区（从 SecurityView 抽离后单测）。
 *
 * 重点钉住三件事：分区独立失败不牵连整页、确认词把关（不一致绝不发请求）、
 * 提交失败必须留在弹窗里（关掉弹窗＝用户既看不到原因也失去了修改入口）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), put: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
}))
vi.mock('@/api/endpoints', () => ({
  API: { security: { sshPort: () => '/security/ssh-port' } },
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))
vi.mock('@/composables/useModal', () => ({ useModal: () => ({ close: vi.fn() }) }))

const { api, errorText } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useSshPort } = await import('./useSshPort')
const { SSH_PORT_CONFIRM_WORD } = await import('./sshPort')

const state = (over: Record<string, unknown> = {}) => ({
  effective: 22, explicit: true, source_file: '/etc/ssh/sshd_config',
  configured: [22], sshd_present: true, ...over,
})

function make() {
  const acting = ref(false)
  return { ...useSshPort({ acting }), acting }
}

/** 完整的 SshPortChange 夹具：changeMessage 会读 next_steps/listening_ports 等，
 *  少字段会抛错并被当成「提交失败」——夹具不真实则断言毫无意义 */
const changeResp = (over: Record<string, unknown> = {}) => ({
  changed: true, effective: 2222, target_file: '/etc/ssh/sshd_config.d/10-port.conf',
  backup: '/etc/ssh/sshd_config.bak', validated: true, listening_ports: [2222],
  next_steps: [], auto_allowed: true, reloaded: true, ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.get).mockResolvedValue(state())
  vi.mocked(api.put).mockResolvedValue(changeResp())
})

describe('loadSshPort：独立失败', () => {
  it('读取失败只记在本分区，不抛给页面', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('boom'))
    const m = make()
    await m.loadSshPort()
    expect(m.sshPortErr.value).toBe('E:Error: boom')
    expect(m.sshPort.value).toBeNull()
  })

  it('成功后回填现状', async () => {
    const m = make()
    await m.loadSshPort()
    expect(m.sshPort.value!.effective).toBe(22)
    expect(m.sshPortErr.value).toBe('')
  })
})

describe('askEditPort / submitPort：二次确认', () => {
  it('打开弹窗预填生效端口，确认词与错误清空、默认不保留旧端口', async () => {
    const m = make()
    await m.loadSshPort()
    m.portConfirm.value = '上次残留'
    m.portDialogErr.value = '旧错误'
    m.keepOld.value = true
    m.askEditPort()
    expect(m.portInput.value).toBe('22')
    expect(m.portConfirm.value).toBe('')
    expect(m.portDialogErr.value).toBe('')
    expect(m.keepOld.value, '白名单模型默认删旧端口，保留必须显式勾选').toBe(false)
    expect(m.editingPort.value).toBe(true)
  })

  it('确认词不一致：绝不发请求，错误就近显示', async () => {
    const m = make()
    await m.loadSshPort()
    m.askEditPort()
    m.portInput.value = '2222'
    m.portConfirm.value = '随便写'
    await m.submitPort()
    expect(api.put).not.toHaveBeenCalled()
    expect(m.confirmErr.value).toContain(SSH_PORT_CONFIRM_WORD)
    expect(m.acting.value).toBe(false)
  })

  it('端口非法：连确认词都不校验，直接返回', async () => {
    const m = make()
    await m.loadSshPort()
    m.askEditPort()
    m.portInput.value = '22'          // 与当前端口相同
    m.portConfirm.value = SSH_PORT_CONFIRM_WORD
    await m.submitPort()
    expect(api.put).not.toHaveBeenCalled()
    expect(m.confirmErr.value).toBe('')
  })

  it('成功：载荷含 port/keep_old/confirm_token，关闭弹窗并重读现状', async () => {
    const m = make()
    await m.loadSshPort()
    m.askEditPort()
    m.portInput.value = '2222'
    m.portConfirm.value = SSH_PORT_CONFIRM_WORD
    m.keepOld.value = false
    vi.mocked(api.get).mockClear()
    await m.submitPort()
    expect(api.put).toHaveBeenCalledWith('/security/ssh-port', {
      port: 2222, keep_old: false, confirm_token: SSH_PORT_CONFIRM_WORD,
    })
    expect(m.editingPort.value).toBe(false)
    // 弹窗里不得留下错误：吞异常的 catch 会让「成功」看起来像失败
    expect(m.portDialogErr.value).toBe('')
    expect(api.get).toHaveBeenCalledTimes(1)   // 重新读取现状
    expect(toast).toHaveBeenCalled()
    expect(m.acting.value).toBe(false)
  })

  it('过渡态收敛：配置里有多余端口时同端口可提交，勾着保留旧端口则不可提交', async () => {
    vi.mocked(api.get).mockResolvedValue(state({ effective: 2222, configured: [2222, 22] }))
    const m = make()
    await m.loadSshPort()
    m.askEditPort()
    expect(m.portInput.value).toBe('2222')
    expect(m.portInvalid.value, '不勾保留旧端口时，同端口提交就是收敛动作').toBe('')
    m.portConfirm.value = SSH_PORT_CONFIRM_WORD
    expect(m.portSubmittable.value).toBe(true)
    m.keepOld.value = true
    expect(m.portInvalid.value).toContain('取消勾选')
    expect(m.portSubmittable.value, '勾着保留旧端口提交同端口是 no-op，必须禁用').toBe(false)
  })

  it('失败：弹窗不关闭，错误留在弹窗里，动作锁复位', async () => {
    vi.mocked(api.put).mockRejectedValue(new Error('端口被占用'))
    const m = make()
    await m.loadSshPort()
    m.askEditPort()
    m.portInput.value = '2222'
    m.portConfirm.value = SSH_PORT_CONFIRM_WORD
    await m.submitPort()
    expect(m.editingPort.value).toBe(true)
    expect(m.portDialogErr.value).toBe('E:Error: 端口被占用')
    expect(m.acting.value).toBe(false)
    expect(toast).not.toHaveBeenCalled()
    expect(errorText).toHaveBeenCalled()
  })
})
