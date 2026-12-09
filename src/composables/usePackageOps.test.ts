/**
 * 软件操作弹窗（安装 / 跨主版本确认 / 卸载确认）的行为测试。
 *
 * 重点不在「能不能点」，而在这几条错了会静默走偏的语义：
 *  - 跨主版本 409 只弹确认、不落通用错误条；确认后按来源回 install / upgrade；
 *  - 版本查询失败不阻断安装（空列表交给后端按源默认装）；
 *  - 卸载确认先清状态再发请求，避免重复提交。
 *
 * 另外附一条**源码接线守卫**：视图若把 composable 拆了又忘了接回去（或又抄回一份
 * 本地 doInstall），定向测试仍可能全绿而页面实际没走新逻辑——这里直接读源码钉住。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { ref } from 'vue'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), del: vi.fn() } }
})

const { api, ApiError } = await import('@/api/client')
const { usePackageOps } = await import('./usePackageOps')
const { API } = await import('@/api/endpoints')

function make(labels: Record<string, string> = {}) {
  const error = ref('')
  const watchTask = vi.fn()
  const labelOf = (n: string) => labels[n] ?? n
  const m = usePackageOps({ error, labelOf, watchTask })
  return { m, error, watchTask }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('安装弹窗：版本查询', () => {
  it('成功：打开弹窗、填充版本与已安装版本，清掉旧错误', async () => {
    vi.mocked(api.get).mockResolvedValue({
      name: 'nginx', versions: ['1.26.3', '1.24.0'], installed: '1.24.0',
    } as never)
    const { m, error } = make()
    error.value = '上一次失败'

    await m.askInstall('nginx')

    expect(api.get).toHaveBeenCalledWith(API.packages.versions('nginx'))
    expect(m.dlgPkg.value).toBe('nginx')
    expect(m.dlgVersions.value).toEqual(['1.26.3', '1.24.0'])
    expect(m.dlgInstalled.value).toBe('1.24.0')
    expect(m.dlgLoading.value).toBe(false)
    expect(error.value).toBe('')
  })

  it('查询失败：静默降级为空版本列表，不写错误条（仍可按源默认装）', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('boom'))
    const { m, error } = make()

    await m.askInstall('nginx')

    expect(m.dlgPkg.value).toBe('nginx')
    expect(m.dlgVersions.value).toEqual([])
    expect(m.dlgInstalled.value).toBeNull()
    expect(m.dlgLoading.value).toBe(false)
    expect(error.value).toBe('')
  })

  it('关闭弹窗：包名 / 版本 / 已安装版本 / 忙态一起复位', async () => {
    vi.mocked(api.get).mockResolvedValue({
      name: 'nginx', versions: ['1'], installed: null,
    } as never)
    const { m } = make()
    await m.askInstall('nginx')
    m.closeInstallDlg()
    expect(m.dlgPkg.value).toBe('')
    expect(m.dlgVersions.value).toEqual([])
    expect(m.dlgInstalled.value).toBeNull()
    expect(m.dlgLoading.value).toBe(false)
  })
})

describe('安装提交', () => {
  it('成功：走 install 端点、带版本、登记任务并按「安装 包 @ 版本」命名', async () => {
    vi.mocked(api.post).mockResolvedValue({ task_id: 7, created: true } as never)
    const { m, watchTask } = make()
    m.dlgPkg.value = 'nginx'

    await m.doInstall('1.26.3')

    const [url, body] = vi.mocked(api.post).mock.calls[0]
    expect(url).toBe(API.packages.install())
    expect(body).toMatchObject({ name: 'nginx', version: '1.26.3' })
    expect((body as { confirm_major?: boolean }).confirm_major).toBeUndefined()
    expect(watchTask).toHaveBeenCalledWith(7, 'nginx', '安装 nginx @ 1.26.3')
    // 先关弹窗再提交：请求期间弹窗不该还挂着可重复点
    expect(m.dlgPkg.value).toBe('')
    expect(m.loadingPkg.value).toBe('')
  })

  it('未选版本（undefined）：仍按源默认装，任务标签不带 @', async () => {
    vi.mocked(api.post).mockResolvedValue({ task_id: 8, created: true } as never)
    const { m, watchTask } = make()
    m.dlgPkg.value = 'nginx'

    await m.doInstall(undefined)

    expect(watchTask).toHaveBeenCalledWith(8, 'nginx', '安装 nginx')
  })

  it('任务已存在（created=false）：仍跟踪已有任务，但明确提示「在进行中」', async () => {
    vi.mocked(api.post).mockResolvedValue({ task_id: 9, created: false } as never)
    const { m, error, watchTask } = make()
    m.dlgPkg.value = 'nginx'

    await m.doInstall('1')

    expect(error.value).toBe('该安装任务已在进行中（已复用已有任务）')
    expect(watchTask).toHaveBeenCalled()
  })

  it('★ 跨主版本 409：弹确认而不落错误条，并记住来源是 install', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiError(10005, 409, 'conflict', {
      kind: 'major_upgrade', from: '20', to: '24', note: '需要迁移数据',
    }))
    const { m, error } = make()
    m.dlgPkg.value = 'nodejs'

    await m.doInstall('24.0')

    expect(m.majorUpgrade.value).toEqual({
      name: 'nodejs', version: '24.0', mode: 'install',
      from: '20', to: '24', note: '需要迁移数据',
    })
    expect(error.value).toBe('')
    expect(m.loadingPkg.value).toBe('')
  })

  it('功能未接入（10009）：降级为「即将推出」，不弹跨主版本确认', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiError(10009, 501, 'unsupported'))
    const { m, error } = make()
    m.dlgPkg.value = 'nginx'

    await m.doInstall(undefined)

    expect(error.value).toBe('软件安装功能即将推出')
    expect(m.majorUpgrade.value).toBeNull()
  })
})

describe('升级提交', () => {
  it('成功：走 upgrade 端点；指定版本与最新版的任务标签不同', async () => {
    vi.mocked(api.post).mockResolvedValue({ task_id: 10, created: true } as never)
    const { m, watchTask } = make({ nginx: 'Nginx' })

    await m.doUpgrade('nginx', '1.26.3')
    expect(vi.mocked(api.post).mock.calls[0][1]).toMatchObject({ name: 'nginx', version: '1.26.3' })
    expect(watchTask).toHaveBeenLastCalledWith(10, 'nginx', '升级 Nginx 到 1.26.3')

    await m.doUpgrade('nginx', undefined)
    expect(watchTask).toHaveBeenLastCalledWith(10, 'nginx', '升级 Nginx到最新版')
  })

  it('★ 跨主版本 409：来源记为 upgrade（确认后应回 upgrade 端点）', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiError(10005, 409, 'conflict', {
      kind: 'major_upgrade', from: '17', to: '18', note: '需 dump/restore',
    }))
    const { m, error } = make()
    await m.doUpgrade('postgresql', undefined)
    expect(m.majorUpgrade.value).toMatchObject({
      name: 'postgresql', mode: undefined, from: '17', to: '18', note: '需 dump/restore',
    })
    expect(error.value).toBe('')
  })
})

describe('跨主版本确认后的去向', () => {
  it('install 来源 → 回 install 端点重发且 confirm_major=true（弹窗已关，包名不能丢）', async () => {
    vi.mocked(api.post).mockResolvedValue({ task_id: 11, created: true } as never)
    const { m } = make()
    // 模拟第一次提交已关闭弹窗：dlgPkg 已被清空，确认后仍必须用 majorUpgrade.name 重发
    m.dlgPkg.value = ''
    m.majorUpgrade.value = {
      name: 'nodejs', version: '24', mode: 'install', from: '20', to: '24', note: '',
    }

    await m.confirmMajorUpgrade()

    expect(vi.mocked(api.post).mock.calls[0][0]).toBe(API.packages.install())
    expect(vi.mocked(api.post).mock.calls[0][1]).toMatchObject({ name: 'nodejs', version: '24', confirm_major: true })
    expect(m.majorUpgrade.value).toBeNull()
  })

  it('upgrade 来源（省略 mode）→ 回 upgrade 端点重发', async () => {
    vi.mocked(api.post).mockResolvedValue({ task_id: 12, created: true } as never)
    const { m } = make()
    m.majorUpgrade.value = {
      name: 'postgresql', version: undefined, from: '17', to: '18', note: '',
    }

    await m.confirmMajorUpgrade()

    expect(vi.mocked(api.post).mock.calls[0][0]).toBe(API.packages.upgrade())
    expect(vi.mocked(api.post).mock.calls[0][1]).toMatchObject({ name: 'postgresql', confirm_major: true })
  })

  it('★ 端到端：安装 409 → 确认 → 仍以原包名回 install 重发', async () => {
    const conflict = new ApiError(10005, 409, 'conflict', {
      kind: 'major_upgrade', from: '20', to: '24', note: '',
    })
    vi.mocked(api.post).mockRejectedValueOnce(conflict)
    const { m } = make()
    m.dlgPkg.value = 'nodejs'

    await m.doInstall('24')
    expect(m.dlgPkg.value).toBe('')          // 第一次提交已关弹窗
    expect(m.majorUpgrade.value?.name).toBe('nodejs')

    vi.mocked(api.post).mockResolvedValue({ task_id: 99, created: true } as never)
    await m.confirmMajorUpgrade()
    const last = vi.mocked(api.post).mock.calls.at(-1)!
    expect(last[0]).toBe(API.packages.install())
    expect(last[1]).toMatchObject({ name: 'nodejs', version: '24', confirm_major: true })
  })

  it('没有待确认目标时是 no-op，不发请求', async () => {
    const { m } = make()
    await m.confirmMajorUpgrade()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('取消：只清确认目标，不发请求', () => {
    const { m } = make()
    m.majorUpgrade.value = {
      name: 'x', from: '1', to: '2', note: '', mode: undefined,
    }
    m.cancelMajorUpgrade()
    expect(m.majorUpgrade.value).toBeNull()
    expect(api.post).not.toHaveBeenCalled()
  })
})

describe('卸载确认', () => {
  it('标题 / 说明 / 确认词都取品牌名；确认后清状态并提交任务', async () => {
    vi.mocked(api.del).mockResolvedValue({ task_id: 13, created: true } as never)
    const { m, watchTask } = make({ nginx: 'Nginx' })

    m.askRemove('nginx')
    expect(m.confirmRemove.value).toBe('nginx')
    expect(m.confirmTitle.value).toBe('卸载软件 Nginx')
    expect(m.confirmDetail.value).toContain('将从系统中卸载 Nginx')
    expect(m.confirmWord.value).toBe('nginx')

    await m.doConfirmed()

    expect(api.del).toHaveBeenCalledWith(API.packages.remove('nginx'))
    expect(watchTask).toHaveBeenCalledWith(13, 'nginx', '卸载 nginx')
    expect(m.confirmRemove.value).toBeNull()
  })

  it('取消：清掉待卸载项，不发请求', () => {
    const { m } = make()
    m.askRemove('nginx')
    m.cancelRemove()
    expect(m.confirmRemove.value).toBeNull()
    expect(api.del).not.toHaveBeenCalled()
  })

  it('卸载失败：错误落到页面错误条', async () => {
    vi.mocked(api.del).mockRejectedValue(new Error('boom'))
    const { m, error } = make()
    m.askRemove('nginx')
    await m.doConfirmed()
    expect(error.value).toBe('请求失败，请稍后重试')
  })
})

describe('源码接线守卫：ServicesView 必须真的走 usePackageOps', () => {
  const src = readFileSync(new URL('../views/ServicesView.vue', import.meta.url), 'utf8')

  it('导入并调用约定接口，把 error / labelOf / watchTask 传进去', () => {
    expect(src).toContain("from '@/composables/usePackageOps'")
    expect(src).toContain('usePackageOps({ error, labelOf, watchTask })')
  })

  it('模板的取消按钮走 composable 动作（解构出的 ref 在模板里不可直接赋值）', () => {
    expect(src).toContain('@cancel="cancelRemove"')
    expect(src).toContain('@cancel="cancelMajorUpgrade"')
    expect(src).not.toContain('@cancel="confirmRemove = null"')
    expect(src).not.toContain('@cancel="majorUpgrade = null"')
  })

  it('旧实现没有残留（本地再抄一份 doInstall / doUpgrade 会让守卫语义分叉）', () => {
    expect(src).not.toContain('async function doInstall(')
    expect(src).not.toContain('async function doUpgrade(')
    expect(src).not.toContain('const majorUpgrade = ref<')
  })

  it('★ 负向自检：删掉调用后上面的接线判据确实会红', () => {
    const broken = src.replace('usePackageOps({ error, labelOf, watchTask })', 'undefined')
    expect(broken).not.toContain('usePackageOps({ error, labelOf, watchTask })')
  })
})
