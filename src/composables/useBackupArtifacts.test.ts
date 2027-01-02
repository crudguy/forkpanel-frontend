// @vitest-environment jsdom
/**
 * 备份产物：本地产物列表 + 远端副本清单 + 恢复确认。
 *
 * 这些语义错了会静默出事故：
 *  - 切换计划后，在途的产物 / 远端响应必须失效，否则 A 的清单会写进 B；
 *  - 面板库（kind=panel）不支持在线恢复，必须给离线步骤而不是假按钮；
 *  - 恢复失败要关框 + toast：ConfirmDialog 已清空确认词，错误再写框内会被遮罩挡住。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { ref } from 'vue'
import type { Plan } from './backupModel'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { get: vi.fn(), post: vi.fn() } }
})
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))

const { api, ApiError } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { API } = await import('@/api/endpoints')
const { useBackupArtifacts } = await import('./useBackupArtifacts')

function plan(over: Partial<Plan> = {}): Plan {
  return {
    id: 1, kind: 'site', target: 'demo', cron_expr: null, keep_count: 7,
    dest_dir: 'plans', enabled: true, last_run_at: null, last_result: null,
    encrypt: true, remote_kind: null, remote_url: null, remote_bucket: null,
    remote_prefix: null, remote_region: null, remote_user: null, remote_has_secret: false,
    ...over,
  }
}

function artifact(name: string, size = 1, mtime = 1) {
  return { name, size, mtime }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function make() {
  const error = ref('')
  const busy = ref(false)
  const selName = ref('')
  const m = useBackupArtifacts({ error, busy, selName })
  return { m, error, busy, selName }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('产物列表', () => {
  it('打开成功：默认选中 mtime 最新的一份，旧计划选择不串入，按时间倒序展示最新在前', async () => {
    vi.mocked(api.get).mockResolvedValue([
      artifact('b.tar.gz', 2, 200), artifact('c.tar.gz', 3, 300), artifact('a.tar.gz', 1, 100),
    ] as never)
    const { m, error, selName } = make()
    error.value = '上一次失败'
    selName.value = 'old.tar.gz'

    await m.showArtifacts(plan({ id: 2 }))

    expect(api.get).toHaveBeenCalledWith(API.backups.artifacts(2))
    expect(m.curArtifacts.value?.plan.id).toBe(2)
    // 默认目标是 mtime 最新的 c.tar.gz（不是旧计划的 old.tar.gz，也不是数组首项 b.tar.gz）
    expect(selName.value).toBe('c.tar.gz')
    expect(error.value).toBe('')
    expect(m.artRows.value.map((x) => x.name)).toEqual(['c.tar.gz', 'b.tar.gz', 'a.tar.gz'])
    // 换计划时远端清单必须归零，否则会让人以为新计划在远端有产物
    expect(m.remoteItems.value).toBeNull()
  })

  it('清单为空时默认选中为空（不会残留上一计划的产物名）', async () => {
    vi.mocked(api.get).mockResolvedValue([] as never)
    const { m, selName } = make()
    selName.value = 'old.tar.gz'

    await m.showArtifacts(plan({ id: 2 }))

    expect(selName.value).toBe('')
    expect(m.curArtifacts.value?.items).toEqual([])
  })

  it('快速切换计划：先发的慢响应不能覆盖后发的清单', async () => {
    const d1 = deferred<unknown>()
    const d2 = deferred<unknown>()
    vi.mocked(api.get)
      .mockReturnValueOnce(d1.promise as never)
      .mockReturnValueOnce(d2.promise as never)
    const { m } = make()

    const p1 = m.showArtifacts(plan({ id: 1, target: 'a' }))
    const p2 = m.showArtifacts(plan({ id: 2, target: 'b' }))
    d2.resolve([artifact('b.tar.gz', 1, 1)])
    await p2
    d1.resolve([artifact('a.tar.gz', 1, 1)])
    await p1

    expect(m.curArtifacts.value?.plan.id).toBe(2)
    expect(m.curArtifacts.value?.items[0].name).toBe('b.tar.gz')
  })

  it('读取失败：页面级 error 说出来', async () => {
    vi.mocked(api.get).mockRejectedValue(new ApiError(40000, 500, '读取炸了'))
    const { m, error } = make()
    await m.showArtifacts(plan())
    expect(error.value).toContain('读取炸了')
  })

  it('关闭产物卡片：清掉当前计划', async () => {
    vi.mocked(api.get).mockResolvedValue([artifact('a.tar.gz')] as never)
    const { m } = make()
    await m.showArtifacts(plan())
    m.closeArtifacts()
    expect(m.curArtifacts.value).toBeNull()
  })

  it('下载地址对文件名编码', () => {
    const { m } = make()
    expect(m.artifactDownloadUrl(2, 'a b.tar.gz')).toContain('/api/v1/backups/2/artifacts/a%20b.tar.gz')
  })
})

describe('远端副本清单', () => {
  it('读取成功：写入清单并清掉旧错误', async () => {
    vi.mocked(api.get).mockResolvedValue({ items: ['remote-a.tar.gz', 'remote-b.tar.gz'] } as never)
    const { m } = make()
    m.remoteError.value = '旧的'

    await m.loadRemote(plan({ id: 3 }))

    expect(api.get).toHaveBeenCalledWith(API.backups.remoteArtifacts(3))
    expect(m.remoteItems.value).toEqual(['remote-a.tar.gz', 'remote-b.tar.gz'])
    expect(m.remoteError.value).toBe('')
    expect(m.remoteLoading.value).toBe(false)
  })

  it('远端不可达：如实报错并给空清单（看不到 ≠ 没有）', async () => {
    vi.mocked(api.get).mockRejectedValue(new ApiError(40000, 504, '远端超时'))
    const { m } = make()

    await m.loadRemote(plan())

    expect(m.remoteError.value).toContain('远端超时')
    expect(m.remoteItems.value).toEqual([])
    expect(m.remoteLoading.value).toBe(false)
  })

  it('在途远端响应在关闭卡片后失效', async () => {
    const d = deferred<unknown>()
    vi.mocked(api.get).mockReturnValue(d.promise as never)
    const { m } = make()

    const p = m.loadRemote(plan({ id: 1 }))
    m.closeArtifacts()
    d.resolve({ items: ['late.tar.gz'] })
    await p

    expect(m.remoteItems.value).toBeNull()
  })

  it('收起远端：清掉清单', async () => {
    vi.mocked(api.get).mockResolvedValue({ items: ['a'] } as never)
    const { m } = make()
    await m.loadRemote(plan())
    m.closeRemote()
    expect(m.remoteItems.value).toBeNull()
  })
})

describe('恢复确认', () => {
  it('面板库不给在线恢复按钮：改弹离线步骤', () => {
    const { m, error } = make()
    error.value = '旧的'

    m.askRestore(plan({ kind: 'panel', target: 'panel' }), 'panel-1.db')

    expect(error.value).toBe('')
    expect(m.restoreConfirm.value).toBeNull()
    expect(m.panelRestoreHint.value).toEqual({ name: 'panel-1.db' })
  })

  it('站点产物：弹确认框，密钥提示只认产物后缀（.enc = 加密）', () => {
    const { m } = make()
    m.askRestore(plan({ kind: 'site' }), 'demo.tar.gz.enc', true)

    expect(m.restoreConfirm.value).toMatchObject({ name: 'demo.tar.gz.enc', fromRemote: true })
    expect(m.restoreKeyWarn.value?.encrypted).toBe(true)
    expect(m.restoreKeyWarn.value?.level).toBe('warn')
  })

  it('未加密产物：红色提示，并说明改过密钥的后果', () => {
    const { m } = make()
    m.askRestore(plan({ kind: 'site' }), 'demo.tar.gz')

    expect(m.restoreKeyWarn.value?.encrypted).toBe(false)
    expect(m.restoreKeyWarn.value?.level).toBe('danger')
    expect(m.restoreKeyWarn.value?.text).toContain('密钥')
  })

  it('取消 / 关闭指引只清对应状态', () => {
    const { m } = make()
    m.askRestore(plan({ kind: 'db' }), 'demo.sql')
    m.cancelRestore()
    expect(m.restoreConfirm.value).toBeNull()

    m.askRestore(plan({ kind: 'panel' }), 'panel-1.db')
    m.closePanelHint()
    expect(m.panelRestoreHint.value).toBeNull()
  })
})

describe('发起恢复', () => {
  it('成功：带确认词与 from_remote，提交后关框', async () => {
    vi.mocked(api.post).mockResolvedValue({ task_id: 't-1' } as never)
    const { m, busy } = make()
    m.askRestore(plan({ id: 4, kind: 'site' }), 'demo.tar.gz.enc', true)

    await m.restoreFrom()

    const [url, body] = vi.mocked(api.post).mock.calls[0]
    expect(url).toBe(API.backups.restore(4))
    expect(body).toMatchObject({ artifact: 'demo.tar.gz.enc', confirm_token: '覆盖恢复', from_remote: true })
    expect(m.restoreConfirm.value).toBeNull()
    expect(busy.value).toBe(false)
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('恢复任务已提交'))
  })

  it('本地恢复不带 from_remote', async () => {
    vi.mocked(api.post).mockResolvedValue({ task_id: 't-2' } as never)
    const { m } = make()
    m.askRestore(plan({ id: 4 }), 'demo.tar.gz')

    await m.restoreFrom()

    const [, body] = vi.mocked(api.post).mock.calls[0]
    expect('from_remote' in (body as object)).toBe(false)
  })

  it('失败：关框 + err toast（错误写框内会被遮罩挡住）', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiError(40000, 500, '恢复炸了'))
    const { m, busy } = make()
    m.askRestore(plan({ id: 4 }), 'demo.tar.gz')

    await m.restoreFrom()

    expect(m.restoreConfirm.value).toBeNull()
    expect(busy.value).toBe(false)
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('恢复失败'), 'err')
  })

  it('没有待恢复项时是空操作', async () => {
    const { m } = make()
    await m.restoreFrom()
    expect(api.post).not.toHaveBeenCalled()
  })
})

describe('复制面板库离线步骤', () => {
  it('成功：复制完整三步并提示', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { m } = make()

    await m.copyPanelRestore()

    expect(writeText).toHaveBeenCalledWith(m.PANEL_RESTORE_CMDS.join('\n'))
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('命令已复制'))
  })

  it('浏览器不允许自动复制：明确让用户手动选，不假装成功', async () => {
    const writeText = vi.fn(async () => { throw new Error('denied') })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { m } = make()

    await m.copyPanelRestore()

    expect(toast).toHaveBeenCalledWith(expect.stringContaining('手动'), 'warn')
  })
})

describe('源码接线守卫', () => {
  it('BackupsView 必须消费 useBackupArtifacts，且模板不再直接给解构 ref 赋值', () => {
    const src = readFileSync('src/views/BackupsView.vue', 'utf8')
    expect(src).toContain("from '@/composables/useBackupArtifacts'")
    expect(src).toContain('useBackupArtifacts({')
    for (const name of ['showArtifacts', 'askRestore', 'restoreFrom', 'loadRemote', 'closeArtifacts']) {
      expect(src).toMatch(new RegExp(`\\b${name}\\b`))
    }
    expect(src).not.toContain('const curArtifacts = ref<')
    expect(src).not.toContain('async function showArtifacts(')
    // 解构出的 ref 在模板里不可直接赋值，取消 / 关闭都走方法
    expect(src).not.toContain('@cancel="restoreConfirm = null"')
    expect(src).toContain('@cancel="cancelRestore"')
  })
})
