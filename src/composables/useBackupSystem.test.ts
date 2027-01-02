/**
 * 系统自动备份（面板库每日快照）的只读列表。
 *
 * 这一卡的全部价值是「让你知道面板在悄悄备份」：失败必须可见，实际保留份数
 * 必须来自后端生效值（写死 7 会在改过 backup_keep 的机器上说谎），每日开关
 * 的关闭态要和「还没到 03:30」区分开。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { get: vi.fn() } }
})

const { api, ApiError } = await import('@/api/client')
const { API } = await import('@/api/endpoints')
const { useBackupSystem } = await import('./useBackupSystem')

function resp(over: Record<string, unknown> = {}) {
  return {
    dir: '/var/lib/forkpanel/backups',
    items: [
      { name: 'panel-100.db', size: 10, mtime: 100 },
      { name: 'panel-300.db', size: 30, mtime: 300 },
      { name: 'panel-200.db', size: 20, mtime: 200 },
    ],
    keep: 7,
    daily_backup: true,
    ...over,
  } as never
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('loadSystem：实际生效值', () => {
  it('成功：列表 / 实际保留份数 / 每日开关都取后端值，并清掉旧错误', async () => {
    vi.mocked(api.get).mockResolvedValue(resp({ keep: 30, daily_backup: false }))
    const m = useBackupSystem()
    m.sysError.value = '上一次失败'

    await m.loadSystem()

    expect(api.get).toHaveBeenCalledWith(API.backups.system())
    expect(m.sysItems.value).toHaveLength(3)
    expect(m.sysKeep.value).toBe(30)
    expect(m.sysDailyOn.value).toBe(false)
    expect(m.sysError.value).toBe('')
    expect(m.sysLoading.value).toBe(false)
  })

  it('daily_backup 缺省按开启处理（老后端兼容）', async () => {
    vi.mocked(api.get).mockResolvedValue(resp({ daily_backup: undefined }))
    const m = useBackupSystem()
    await m.loadSystem()
    expect(m.sysDailyOn.value).toBe(true)
  })

  it('失败必须说出来：静默空白等于骗人', async () => {
    vi.mocked(api.get).mockRejectedValue(new ApiError(40000, 500, '读取炸了'))
    const m = useBackupSystem()

    await m.loadSystem()

    expect(m.sysError.value).toContain('读取炸了')
    expect(m.sysLoading.value).toBe(false)
  })
})

describe('表格：默认按时间倒序（最新快照在前）', () => {
  it('sysRows 最新 mtime 在最前，并可切换排序', async () => {
    vi.mocked(api.get).mockResolvedValue(resp())
    const m = useBackupSystem()
    await m.loadSystem()

    expect(m.sysRows.value.map((x) => x.name)).toEqual([
      'panel-300.db', 'panel-200.db', 'panel-100.db',
    ])
    expect(m.sysIsSorted('mtime')).toBe(true)

    m.sysToggleSort('mtime')
    expect(m.sysSortDir.value).toBe('asc')
    expect(m.sysRows.value[0].name).toBe('panel-100.db')
  })

  it('总数 / 分页大小由列表推导', async () => {
    vi.mocked(api.get).mockResolvedValue(resp())
    const m = useBackupSystem()
    await m.loadSystem()

    expect(m.sysTotal.value).toBe(3)
    expect(m.sysPageCount.value).toBe(1)
    m.sysChangeSize(2)
    expect(m.sysPageCount.value).toBe(2)
  })
})

describe('下载地址', () => {
  it('走同源端点并对文件名做编码', () => {
    const m = useBackupSystem()
    expect(m.systemDownloadUrl('panel-1.db')).toBe(API.backups.systemDownload('panel-1.db'))
    expect(m.systemDownloadUrl('a b.db')).toContain('a%20b.db')
  })
})

describe('源码接线守卫', () => {
  it('BackupsView 必须消费 useBackupSystem，且不得再抄回本地 loadSystem', () => {
    const src = readFileSync('src/views/BackupsView.vue', 'utf8')
    expect(src).toContain("from '@/composables/useBackupSystem'")
    expect(src).toContain('useBackupSystem()')
    for (const name of ['sysRows', 'sysKeep', 'sysDailyOn', 'systemDownloadUrl', 'loadSystem']) {
      expect(src).toMatch(new RegExp(`\\b${name}\\b`))
    }
    expect(src).not.toContain('async function loadSystem(')
    expect(src).not.toContain('const sysItems = ref<')
  })
})
