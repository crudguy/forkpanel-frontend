/**
 * 数据库只读浏览（从 DatabasesView 抽离后单测）。
 *
 * 重点钉住两个静默故障：
 *  - 序号守卫：快速切库/翻页时丢弃过期响应，否则旧表数据盖到新表上；
 *  - 层级判定：`tables` 为空可能是"真没有"或"还没查回来"，文案必须分开。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), download: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
}))
vi.mock('@/api/endpoints', () => ({
  API: {
    db: {
      databases: (id: number) => `/db/${id}/databases`,
      schemas: (id: number, db: string) => `/db/${id}/schemas/${db}`,
      tables: (id: number, db: string) => `/db/${id}/tables/${db}`,
      rows: (id: number, db: string, t: string) => `/db/${id}/rows/${db}/${t}`,
      exportCsv: (id: number, db: string, t: string) => `/db/${id}/export/${db}/${t}`,
    },
  },
}))

const { api } = await import('@/api/client')
const { useDbBrowse, browsePageCount, browseLevelInput, BROWSE_DEFAULT_SIZE } = await import('./useDbBrowse')

const conn = (over: Record<string, unknown> = {}) => ({
  id: 1, name: 'local', engine: 'sqlite', default_db: 'app', ...over,
})

function make() {
  const error = ref(''), tab = ref('conns'), busy = ref(false)
  const m = useDbBrowse({ error, tab, busy, isLocalEngine: k => k === 'sqlite' })
  return { ...m, error, tab, busy }
}

/** 让 api.get 按 URL 返回可编排的 Promise，便于制造"响应晚到" */
function deferred() {
  let resolve!: (v: unknown) => void
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => { vi.clearAllMocks(); vi.mocked(api.get).mockResolvedValue([]) })

describe('纯函数：分页与层级输入', () => {
  it('总页数按 total/size 向上取整，无数据时至少 1 页', () => {
    expect(browsePageCount(null, 50)).toBe(1)
    const b = { data: { columns: [], rows: [], page: 1, total: 120 } } as never
    expect(browsePageCount(b, 50)).toBe(3)
    // size=0 不得除零得到 Infinity
    expect(browsePageCount(b, 0)).toBe(1)
  })

  it('无 browse 时层级输入为空，不误判成"库里没表"', () => {
    expect(browseLevelInput(null)).toEqual({
      db: '', schemas: [], schema: '', tables: [], tablesLoading: false,
    })
  })

  it('默认每页 50 沿用历史值', () => {
    expect(BROWSE_DEFAULT_SIZE).toBe(50)
  })
})

describe('下钻流程', () => {
  it('openBrowse 拉库清单 + 自动选中 default_db（命中清单才下钻）', async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/databases')) return ['other', 'app']
      if (url.includes('/schemas')) return []
      if (url.includes('/tables')) return [{ name: 'users', rows: 3, engine: 'sqlite' }]
      return []
    })
    const m = make()
    await m.openBrowse(conn())
    expect(m.tab.value).toBe('data')
    expect(m.browse.value!.dbs).toEqual(['other', 'app'])
    expect(m.browse.value!.db).toBe('app')
    expect(m.browse.value!.tables).toHaveLength(1)
  })

  it('default_db 不在清单里则不猜库，停在选择库…', async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/databases')) return ['other', 'another']
      return []
    })
    const m = make()
    await m.openBrowse(conn({ default_db: 'missing' }))
    expect(m.browse.value!.db).toBe('')
    expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining('/tables/'))
  })

  it('有 schema 层时自动选中默认 schema（PG 恒 public）', async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/databases')) return ['app']
      if (url.includes('/schemas')) return [{ name: 'public' }, { name: 'audit' }]
      return []
    })
    const m = make()
    await m.openBrowse(conn({ engine: 'postgres', default_db: 'app' }))
    expect(m.browse.value!.schema).toBe('public')
  })
})

describe('序号守卫：丢弃过期响应', () => {
  it('切库后旧 schema 响应回来不得覆盖新库', async () => {
    const slow = deferred()
    let call = 0
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/databases')) return ['db1', 'db2']
      if (url.includes('/schemas')) {
        call++
        if (call === 1) return slow.promise as never  // 第一次（db1）慢
        return [{ name: 'public' }]                   // 第二次（db2）快
      }
      return []
    })
    const m = make()
    // default_db 不在清单 → openBrowse 不自动下钻，避免它 await 那个慢响应
    await m.openBrowse(conn({ engine: 'postgres', default_db: '' }))
    const p1 = m.pickDb('db1')   // 发出慢请求（不 await）
    const p2 = m.pickDb('db2')   // 立即切到 db2（快）
    await p2
    expect(m.browse.value!.db).toBe('db2')
    expect(m.browse.value!.schemas).toEqual([{ name: 'public' }])
    // 迟到的 db1 响应回来：不得覆盖 db2
    slow.resolve([{ name: 'stale_schema' }])
    await p1; await Promise.resolve()
    expect(m.browse.value!.schemas).toEqual([{ name: 'public' }])
  })

  it('翻页时旧页数据不得盖到新页', async () => {
    const slow = deferred()
    let call = 0
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/rows/')) {
        call++
        if (call === 1) return slow.promise as never
        return { columns: ['id'], rows: [['2']], page: 2, total: 100 }
      }
      return []
    })
    const m = make()
    await m.openBrowse(conn())
    const p1 = m.pickTable('users', 1)
    const p2 = m.pickTable('users', 2)
    await p2
    expect(m.browse.value!.data!.page).toBe(2)
    slow.resolve({ columns: ['id'], rows: [['1']], page: 1, total: 100 })
    await p1; await Promise.resolve()
    // 第 1 页的迟到响应不得覆盖第 2 页
    expect(m.browse.value!.data!.page).toBe(2)
  })

  it('closeBrowse 自增序号，关闭后在途响应也不回填', async () => {
    const slow = deferred()
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/rows/')) return slow.promise as never
      return []
    })
    const m = make()
    await m.openBrowse(conn())
    const pending = m.pickTable('users', 1)
    m.closeBrowse()
    expect(m.tab.value).toBe('conns')
    expect(m.browse.value).toBeNull()
    slow.resolve({ columns: [], rows: [], page: 1, total: 0 })
    await pending
    expect(m.browse.value).toBeNull(), '关闭后不得被在途响应复活'
  })
})

describe('「全部」档位（逐页拉取）', () => {
  it('按 200/页拉取合并列与行，total 保留', async () => {
    const { PAGE_SIZE_ALL } = await import('@/composables/useTableControls')
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/databases')) return ['app']
      if (url.includes('/schemas')) return []
      if (url.includes('/tables')) return [{ name: 'users', rows: 2, engine: 'sqlite' }]
      if (url.includes('/rows/')) {
        const q = new URL(url, 'http://x').searchParams
        expect(q.get('page_size')).toBe('200')
        return { columns: ['id'], rows: [['1'], ['2']], page: 1, total: 2 }
      }
      return []
    })
    const m = make()
    await m.openBrowse(conn())
    m.browseSize.value = PAGE_SIZE_ALL
    await m.pickTable('users', 1)
    expect(m.browse.value!.data!.columns).toEqual(['id'])
    expect(m.browse.value!.data!.rows).toEqual([['1'], ['2']])
    expect(m.browse.value!.data!.page).toBe(1)
    expect(m.browse.value!.data!.total).toBe(2)
    expect(m.allTruncated.value).toBe(false)
  })

  it('行数超过硬顶：只取前 2000 行并标 truncated，total 仍是真实行数', async () => {
    const { PAGE_SIZE_ALL } = await import('@/composables/useTableControls')
    let rowCalls = 0
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/databases')) return ['app']
      if (url.includes('/schemas')) return []
      if (url.includes('/tables')) return [{ name: 'big', rows: 9999, engine: 'sqlite' }]
      if (url.includes('/rows/')) {
        rowCalls++
        return {
          columns: ['id'],
          rows: Array.from({ length: 200 }, (_, i) => [String(i)]),
          page: Number(new URL(url, 'http://x').searchParams.get('page')),
          total: 9999,
        }
      }
      return []
    })
    const m = make()
    await m.openBrowse(conn())
    m.browseSize.value = PAGE_SIZE_ALL
    await m.pickTable('big', 1)
    expect(rowCalls).toBe(10)
    expect(m.browse.value!.data!.rows).toHaveLength(2000)
    expect(m.browse.value!.data!.total).toBe(9999)
    expect(m.allTruncated.value).toBe(true)
  })
})

describe('错误归位', () => {
  it('拉表失败 → 页面级错误 + 清空表清单（不闪"空库"提示）', async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/databases')) return ['app']
      if (url.includes('/tables')) throw new Error('permission denied')
      return []
    })
    const m = make()
    await m.openBrowse(conn())
    expect(m.error.value).toContain('permission denied')
    expect(m.browse.value!.tables).toEqual([])
    expect(m.browse.value!.tablesLoading).toBe(false)
  })
})
