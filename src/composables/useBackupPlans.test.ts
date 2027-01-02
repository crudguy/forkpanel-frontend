/**
 * 备份计划的「新建 / 编辑 / 执行 / 删除 / 远端自检」行为测试。
 *
 * 重点钉住几条静默出错的语义：
 *  - 远端副本必须同时开静态加密（与后端 400 同口径，前端提前给可操作提示）；
 *  - 保留份数非法时不能发请求；
 *  - 删除确认框的错误必须落在 delErr（写页面级 error 会被遮罩挡住）；
 *  - 编辑态的凭据框永远为空（留空 = 沿用已存凭据，不是清空）。
 *
 * 末尾附源码接线守卫：视图若把动作抄回本地一份，定向测试仍可能全绿而页面没走这里。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { ref, nextTick } from 'vue'
import type { EditPlanState, Plan } from './backupModel'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { post: vi.fn(), patch: vi.fn(), del: vi.fn(), get: vi.fn() } }
})
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))

const { api, ApiError } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { API } = await import('@/api/endpoints')
const { newPlanForm } = await import('./backupModel')
const { useBackupPlans } = await import('./useBackupPlans')

function plan(over: Partial<Plan> = {}): Plan {
  return {
    id: 1, kind: 'panel', target: 'panel', cron_expr: '0 3 * * *',
    keep_count: 7, dest_dir: 'plans', enabled: true,
    last_run_at: null, last_result: null, encrypt: true,
    remote_kind: null, remote_url: null, remote_bucket: null, remote_prefix: null,
    remote_region: null, remote_user: null, remote_has_secret: false,
    ...over,
  }
}

function make() {
  const form = ref(newPlanForm())
  const editPlan = ref<EditPlanState | null>(null)
  const delPlan = ref<Plan | null>(null)
  const delErr = ref('')
  const error = ref('')
  const busy = ref(false)
  const reload = vi.fn(async () => {})
  const m = useBackupPlans({ form, editPlan, delPlan, delErr, error, busy, reload })
  return { m, form, editPlan, delPlan, delErr, error, busy, reload }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('新建计划：前置校验', () => {
  it('保留份数越界 / 非整数：直接拦住，不发请求', async () => {
    const { m, form, error, busy } = make()
    form.value.keep_count = 0
    await m.create()
    expect(error.value).toContain('1-365')
    expect(busy.value).toBe(false)

    error.value = ''
    form.value.keep_count = 7.5
    await m.create()
    expect(error.value).toContain('1-365')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('开了远端却没开静态加密：拦住并说明明文会落到第三方存储', async () => {
    const { m, form, error } = make()
    form.value.remote.kind = 'webdav'
    form.value.remote.url = 'https://dav.example.com'
    form.value.encrypt = false

    await m.create()

    expect(error.value).toContain('静态加密')
    expect(error.value).toContain('第三方存储')
    expect(api.post).not.toHaveBeenCalled()
  })
})

describe('新建计划：请求体', () => {
  it('panel 的目标恒为 panel，即使表单里残留旧站点名', async () => {
    vi.mocked(api.post).mockResolvedValue({} as never)
    const { m, form, reload } = make()
    form.value.kind = 'panel'
    form.value.target = 'old-site'
    form.value.dest_dir = '  '
    form.value.cron_expr = '  '

    await m.create()

    const [url, body] = vi.mocked(api.post).mock.calls[0]
    expect(url).toBe(API.backups.create())
    expect(body).toMatchObject({
      kind: 'panel', target: 'panel', dest_dir: 'plans', keep_count: 7, encrypt: true,
      remote: { remote_kind: 'none' },
    })
    expect((body as { cron_expr?: string }).cron_expr).toBeUndefined()
    expect(reload).toHaveBeenCalled()
  })

  it('site 目标去首尾空白；成功后表单复位成新计划', async () => {
    vi.mocked(api.post).mockResolvedValue({} as never)
    const { m, form } = make()
    form.value.kind = 'site'
    await nextTick()   // 模拟用户先切类型、再输入目标
    form.value.target = '  my-site  '
    form.value.cron_expr = ' 0 4 * * * '
    form.value.keep_count = 14

    await m.create()

    const [, body] = vi.mocked(api.post).mock.calls[0]
    expect(body).toMatchObject({
      kind: 'site', target: 'my-site', cron_expr: '0 4 * * *', keep_count: 14,
    })
    expect(form.value).toEqual(newPlanForm())
  })

  it('提交失败：错误落页面 error，表单保留', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiError(40000, 500, '写入炸了'))
    const { m, form, error, busy } = make()
    form.value.kind = 'site'
    await nextTick()   // 模拟用户先切类型、再输入目标
    form.value.target = 'my-site'

    await m.create()

    expect(error.value).toContain('写入炸了')
    expect(busy.value).toBe(false)
    expect(form.value.target).toBe('my-site')
  })
})

describe('切换类型：目标重置', () => {
  it('从 site 切到 panel 时目标回到 panel，避免把站点名当 panel 提交', async () => {
    const { form } = make()
    form.value.kind = 'site'
    form.value.target = 'my-site'
    await nextTick()

    form.value.kind = 'panel'
    await nextTick()
    expect(form.value.target).toBe('panel')

    form.value.kind = 'db'
    await nextTick()
    expect(form.value.target).toBe('')
  })
})

describe('编辑计划', () => {
  it('回填字段；凭据框永远为空（留空 = 沿用已存凭据）', () => {
    const { m, editPlan, error } = make()
    error.value = '上一次失败'
    const p = plan({
      id: 9, kind: 'site', target: 'demo', encrypt: false, enabled: false,
      remote_kind: 's3', remote_url: 'https://s3.example.com',
      remote_bucket: 'bak', remote_prefix: 'nightly', remote_region: 'us-east-1',
      remote_user: 'key', remote_has_secret: true,
    })

    m.openEditPlan(p)

    expect(error.value).toBe('')
    expect(editPlan.value).toMatchObject({
      plan: p, cron: '0 3 * * *', keep: 7, encrypt: false, enabled: false, dest: 'plans',
      remote: {
        kind: 's3', url: 'https://s3.example.com', bucket: 'bak',
        prefix: 'nightly', region: 'us-east-1', user: 'key', secret: '',
      },
    })
  })

  it('未知远端类型按「仅本地」回填', () => {
    const { m, editPlan } = make()
    m.openEditPlan(plan({ remote_kind: 'ftp' }))
    expect(editPlan.value?.remote.kind).toBe('')
  })

  it('保存校验与新建同口径：保留份数 / 远端必须加密', async () => {
    const { m, editPlan, error } = make()
    m.openEditPlan(plan())
    editPlan.value!.keep = 0
    await m.saveEditPlan()
    expect(error.value).toContain('1-365')

    error.value = ''
    editPlan.value!.keep = 7
    editPlan.value!.remote.kind = 'webdav'
    editPlan.value!.remote.url = 'https://dav.example.com'
    editPlan.value!.encrypt = false
    await m.saveEditPlan()
    expect(error.value).toContain('静态加密')
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('一次提交计划字段 + 远端副本；输出目录留空 = 不改', async () => {
    vi.mocked(api.patch).mockResolvedValue({} as never)
    const { m, editPlan, reload } = make()
    m.openEditPlan(plan({ id: 12 }))
    editPlan.value!.cron = ' 30 2 * * * '
    editPlan.value!.keep = 30
    editPlan.value!.enabled = false
    editPlan.value!.dest = '  '

    await m.saveEditPlan()

    const [url, body] = vi.mocked(api.patch).mock.calls[0]
    expect(url).toBe(API.backups.patch(12))
    expect(body).toMatchObject({
      cron_expr: '30 2 * * *', keep_count: 30, enabled: false,
      remote: { remote_kind: 'none' },
    })
    expect((body as { dest_dir?: string }).dest_dir).toBeUndefined()
    expect(editPlan.value).toBeNull()
    expect(reload).toHaveBeenCalled()
    expect(toast).toHaveBeenCalled()
  })

  it('编辑态不存在时保存是空操作', async () => {
    const { m } = make()
    await m.saveEditPlan()
    expect(api.patch).not.toHaveBeenCalled()
  })
})

describe('远端自检', () => {
  it('用当前编辑态的配置探测，并带上 plan_id 以便后端回退已存凭据', async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true, probe_url: 'https://dav.example.com/probe' } as never)
    const { m, editPlan, busy } = make()
    m.openEditPlan(plan({ id: 3, remote_kind: 'webdav', remote_url: 'https://dav.example.com', remote_has_secret: true }))
    editPlan.value!.remote.secret = ''
    editPlan.value!.remote.user = 'alice'

    await m.testRemote()

    const [url, body] = vi.mocked(api.post).mock.calls[0]
    expect(url).toBe(API.backups.testRemote())
    expect(body).toMatchObject({
      plan_id: 3,
      remote: { remote_kind: 'webdav', remote_url: 'https://dav.example.com', remote_user: 'alice' },
    })
    expect((body as { remote: { remote_secret?: string } }).remote.remote_secret).toBeUndefined()
    expect(busy.value).toBe(false)
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('远端可用'))
  })

  it('探测失败：错误明确标注「远端连接失败」', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiError(40000, 401, '凭据被拒'))
    const { m, error } = make()
    m.openEditPlan(plan({ remote_kind: 's3', remote_url: 'https://s3.example.com' }))

    await m.testRemote()

    expect(error.value).toContain('远端连接失败')
    expect(error.value).toContain('凭据被拒')
  })
})

describe('执行与删除', () => {
  it('执行：提交任务并刷新列表（失败也刷新，任务可能已登记）', async () => {
    vi.mocked(api.post).mockResolvedValue({ task_id: 7 } as never)
    const { m, reload } = make()
    await m.runPlan(plan({ id: 5 }))

    expect(api.post).toHaveBeenCalledWith(API.backups.run(5), {})
    expect(reload).toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('任务 #7'))

    vi.mocked(api.post).mockRejectedValue(new Error('boom'))
    await m.runPlan(plan({ id: 5 }))
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('删除失败：落在 delErr 而不是页面级 error（否则被遮罩挡住）', async () => {
    vi.mocked(api.del).mockRejectedValue(new ApiError(40000, 500, '删除炸了'))
    const { m, delErr, error, delPlan, busy } = make()
    delPlan.value = plan({ id: 8 })

    await m.del(delPlan.value)

    expect(api.del).toHaveBeenCalledWith(API.backups.remove(8))
    expect(delErr.value).toContain('删除炸了')
    expect(error.value).toBe('')
    expect(delPlan.value).not.toBeNull()
    expect(busy.value).toBe(false)
  })

  it('删除成功：关框并刷新', async () => {
    vi.mocked(api.del).mockResolvedValue(undefined as never)
    const { m, delErr, delPlan, reload } = make()
    delPlan.value = plan({ id: 8 })

    await m.del(delPlan.value)

    expect(delErr.value).toBe('')
    expect(delPlan.value).toBeNull()
    expect(reload).toHaveBeenCalled()
  })
})

describe('白话摘要', () => {
  it('新建 / 编辑摘要都来自 cron，并出现在气泡文案里', () => {
    const { m, form, editPlan } = make()
    form.value.cron_expr = '0 3 * * *'
    expect(m.createScheduleText.value).toContain('03:00')
    expect(m.createScheduleTip.value).toContain(m.createScheduleText.value)

    m.openEditPlan(plan({ cron_expr: '30 2 * * *' }))
    expect(m.editScheduleText.value).toContain('02:30')
    expect(editPlan.value?.cron).toBe('30 2 * * *')
    expect(m.editScheduleTip.value).toContain(m.editScheduleText.value)
  })
})

describe('源码接线守卫', () => {
  it('BackupsView 必须消费 useBackupPlans，且不得再抄回本地动作', () => {
    const src = readFileSync('src/views/BackupsView.vue', 'utf8')
    expect(src).toContain("from '@/composables/useBackupPlans'")
    expect(src).toContain('useBackupPlans({')
    for (const name of ['create', 'saveEditPlan', 'testRemote', 'runPlan', 'del']) {
      expect(src).toMatch(new RegExp(`\\b${name}\\b`))
    }
    for (const local of [
      'async function create(',
      'async function saveEditPlan(',
      'async function testRemote(',
      'async function runPlan(',
      'async function del(',
    ]) {
      expect(src).not.toContain(local)
    }
    // 负向自检：守卫真的能识别被删掉的接线
    expect(src.replace("from '@/composables/useBackupPlans'", '')).not.toContain(
      "from '@/composables/useBackupPlans'",
    )
  })
})
