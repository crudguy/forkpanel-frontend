/**
 * 计划任务模板域（从 CronView 抽离）。
 *
 * 行为测试已覆盖真机 DOM；这里快速钉住几条边界：填充时名称必须留空、
 * 用户/超时为空要回落到默认、校验不通过不得发请求、删除当前选中模板要清空选择。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref } from 'vue'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))
vi.mock('@/composables/useModal', () => ({ useModal: () => ({ close: vi.fn() }) }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useCronTemplates } = await import('./useCronTemplates')
const { API } = await import('@/api/endpoints')

interface Tpl {
  id: number; name: string; description: string
  expr: string; command: string; user: string
  timeout_sec: number; webhook_url: string | null
  created_at: number; updated_at: number
}

const tpl = (over: Partial<Tpl> = {}): Tpl => ({
  id: 1, name: '每日备份', description: '凌晨备份数据库',
  expr: '0 3 * * *', command: '/usr/local/bin/backup.sh', user: 'www-data',
  timeout_sec: 3600, webhook_url: 'https://example.com/hook',
  created_at: 1, updated_at: 1, ...over,
})

const emptyForm = () => ({
  name: '', expr: '', command: '', user: 'root', timeout_sec: 1800,
  enabled: true, max_overlap: 1, webhook_url: '',
  webhook_events: ['success', 'failure'] as string[],
})

function make() {
  const form = ref(emptyForm())
  const formErr = ref('')
  const focus = vi.fn()
  const m = useCronTemplates({ form, formErr, emptyForm, focusName: focus })
  return { form, formErr, focus, m }
}

beforeEach(() => { vi.clearAllMocks() })

describe('loadTemplates', () => {
  it('成功写入列表', async () => {
    vi.mocked(api.get).mockResolvedValue([tpl()])
    const { m } = make()
    await m.loadTemplates()
    expect(api.get).toHaveBeenCalledWith(API.cron.templates())
    expect(m.templates.value).toHaveLength(1)
  })

  it('拉取失败静默降级为空列表（模板是锦上添花，不污染整页错误态）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(api.get).mockRejectedValue(new Error('boom'))
    const { m } = make()
    await expect(m.loadTemplates()).resolves.toBeUndefined()
    expect(m.templates.value).toEqual([])
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('applyTemplate', () => {
  it('把模板字段灌进表单：名称留空、清旧错误、提示并聚焦名称框', async () => {
    vi.mocked(api.get).mockResolvedValue([tpl()])
    const { form, formErr, focus, m } = make()
    await m.loadTemplates()
    form.value.name = '旧任务'
    form.value.enabled = false
    formErr.value = '旧错误'
    m.tplPick.value = '1'

    m.applyTemplate()
    expect(form.value).toMatchObject({
      name: '', // 任务名唯一，照抄模板名第二次必撞重名
      expr: '0 3 * * *',
      command: '/usr/local/bin/backup.sh',
      user: 'www-data',
      timeout_sec: 3600,
      webhook_url: 'https://example.com/hook',
      // 其余字段回到空表单默认值：不能把上一次编辑的残留带进来
      enabled: true,
      max_overlap: 1,
    })
    expect(formErr.value).toBe('')
    expect(m.tplNote.value).toContain('每日备份')
    expect(m.tplNote.value).toContain('请填写任务名称')
    expect(focus).not.toHaveBeenCalled()
    await nextTick()
    expect(focus).toHaveBeenCalledTimes(1)
  })

  it('用户/超时为空时回落到 root / 1800（模板历史数据可能不完整）', async () => {
    vi.mocked(api.get).mockResolvedValue([tpl({ user: '', timeout_sec: 0, webhook_url: null })])
    const { form, m } = make()
    await m.loadTemplates()
    m.tplPick.value = '1'
    m.applyTemplate()
    expect(form.value.user).toBe('root')
    expect(form.value.timeout_sec).toBe(1800)
    expect(form.value.webhook_url).toBe('')
  })

  it('选到不存在的模板：清空提示、不动表单', () => {
    const { form, m } = make()
    m.tplNote.value = '上一条提示'
    form.value.name = 'keep'
    m.tplPick.value = '404'
    m.applyTemplate()
    expect(m.tplNote.value).toBe('')
    expect(form.value.name).toBe('keep')
  })
})

describe('saveTemplate', () => {
  it('必填缺失时不发请求，错误就近落到字段上', async () => {
    const { m } = make()
    await m.saveTemplate()
    expect(m.tplErrs.value).toEqual({ name: '请填写模板名' })

    m.tplForm.value.name = 'x'
    await m.saveTemplate()
    expect(m.tplErrs.value).toEqual({ expr: '请填写 cron 表达式' })

    m.tplForm.value.expr = '0 0 * * *'
    await m.saveTemplate()
    expect(m.tplErrs.value).toEqual({ command: '请填写命令' })
    expect(api.post).not.toHaveBeenCalled()
    expect(api.put).not.toHaveBeenCalled()
  })

  it('超时越界（0 或 >604800）不通过', async () => {
    const { m } = make()
    m.tplForm.value = {
      name: 'x', description: '', expr: '0 0 * * *', command: '/bin/true',
      user: 'root', timeout_sec: 0, webhook_url: '',
    }
    await m.saveTemplate()
    expect(m.tplErrs.value.timeout).toBeTruthy()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('新建：POST 载荷被 trim，成功后复位并刷新；失效的旧选择被清空', async () => {
    vi.mocked(api.post).mockResolvedValue({})
    vi.mocked(api.get).mockResolvedValue([])
    const { m } = make()
    m.tplForm.value = {
      name: '  每周清理  ', description: ' 清日志 ', expr: ' 0 4 * * 0 ', command: ' /bin/true ',
      user: '  ', timeout_sec: 600, webhook_url: ' https://x/hook ',
    }
    m.tplPick.value = '9'
    await m.saveTemplate()
    expect(api.post).toHaveBeenCalledWith(API.cron.templates(), {
      // command 原样提交（历史行为，不做 trim）；其余文本字段按既有口径 trim
      name: '每周清理', description: '清日志', expr: '0 4 * * 0', command: ' /bin/true ',
      user: 'root', timeout_sec: 600, webhook_url: 'https://x/hook',
    })
    expect(toast).toHaveBeenCalledWith('已创建模板「每周清理」')
    expect(m.tplEditing.value).toBeNull()
    expect(m.tplForm.value.name).toBe('')
    // 刷新后模板已不存在：选择框不能指向一个不存在的 id
    expect(m.tplPick.value).toBe('')
  })

  it('编辑：PUT 到 /cron/templates/{id}，且回填的值随改随发', async () => {
    vi.mocked(api.put).mockResolvedValue({})
    vi.mocked(api.get).mockResolvedValue([tpl({ name: '每日备份-改' })])
    const { m } = make()
    m.editTemplate(tpl())
    expect(m.tplForm.value.name).toBe('每日备份')
    m.tplForm.value.name = '每日备份-改'
    await m.saveTemplate()
    expect(api.put).toHaveBeenCalledWith(API.cron.template(1), expect.objectContaining({
      name: '每日备份-改',
    }))
    expect(toast).toHaveBeenCalledWith('已保存模板「每日备份-改」')
  })

  it('服务端拒绝：错误可见且 busy 复位', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('no perm'))
    const { m } = make()
    m.tplForm.value = {
      name: 'x', description: '', expr: '0 0 * * *', command: '/bin/true',
      user: 'root', timeout_sec: 60, webhook_url: '',
    }
    await m.saveTemplate()
    expect(m.tplErr.value).toBe('no perm')
    expect(m.tplBusy.value).toBe(false)
  })
})

describe('deleteTemplate', () => {
  it('删除当前选中的模板：清空选择与填充提示', async () => {
    vi.mocked(api.del).mockResolvedValue({})
    vi.mocked(api.get).mockResolvedValue([])
    const { m } = make()
    m.tplPick.value = '1'
    m.tplNote.value = '已按「每日备份」填充'
    m.tplDel.value = tpl()
    await m.deleteTemplate()
    expect(api.del).toHaveBeenCalledWith(API.cron.template(1))
    expect(toast).toHaveBeenCalledWith('已删除模板「每日备份」')
    expect(m.tplPick.value).toBe('')
    expect(m.tplNote.value).toBe('')
  })

  it('删除的不是当前选中项：选择保持不动', async () => {
    vi.mocked(api.del).mockResolvedValue({})
    vi.mocked(api.get).mockResolvedValue([tpl({ id: 2 })])
    const { m } = make()
    m.tplPick.value = '2'
    m.tplDel.value = tpl({ id: 1 })
    await m.deleteTemplate()
    expect(m.tplPick.value).toBe('2')
  })
})
