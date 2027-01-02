/**
 * 文件页批量选择 / 动作（从 FilesView 抽离）。
 *
 * 重点钉住「作用域只认当前页」与「翻页/换目录即清空」：这两条错了，
 * 用户会删掉自己在别的页上从没核对过的文件，而界面看起来一切正常。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref } from 'vue'
import type { FileEntry } from './useFileTabs'

vi.mock('@/api/client', () => ({
  api: { post: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useFileBatch } = await import('./useFileBatch')
const { API } = await import('@/api/endpoints')

const entry = (name: string, over: Partial<FileEntry> = {}): FileEntry => ({
  name, kind: 'file', size: 0, mode: null, owner: null, modified: 0, sensitive: false, ...over,
})

const ROWS = [
  entry('a.txt'),
  entry('b.txt'),
  entry('secret', { sensitive: true }),
  entry('dir', { kind: 'dir' }),
]

function make(rows: FileEntry[] = ROWS) {
  const pageRows = ref(rows)
  const selected = ref(new Set<string>())
  const ask = ref<import('./useFileBatch').FileAsk | null>(null)
  const reload = vi.fn(async () => {})
  const reset = ref(0)
  const m = useFileBatch({
    pageRows,
    selected,
    currentPath: () => '/srv',
    full: (n) => `/srv/${n}`,
    ask,
    reload,
    resetSources: () => [reset.value],
  })
  return { pageRows, selected, ask, reload, reset, m }
}

beforeEach(() => { vi.clearAllMocks() })

describe('选择基集', () => {
  it('受保护条目不可勾、不计入全选', () => {
    const { m } = make()
    expect(m.pageSelectable.value.map((e) => e.name)).toEqual(['a.txt', 'b.txt', 'dir'])
    m.toggle(entry('secret', { sensitive: true }))
    expect(m.selectedEntries.value).toEqual([])
  })

  it('全选 = 选中本页可选项，替换而非并集；取消全选清空', () => {
    const { m, selected } = make()
    selected.value = new Set(['stale'])
    m.allChecked.value = true
    expect([...selected.value].sort()).toEqual(['a.txt', 'b.txt', 'dir'])
    expect(m.allChecked.value).toBe(true)

    m.allChecked.value = false
    expect(selected.value.size).toBe(0)
  })

  it('toggle 增删都产生新 Set（保证响应式），已选可再点取消', () => {
    const { m, selected } = make()
    const before = selected.value
    m.toggle(entry('a.txt'))
    expect(selected.value).not.toBe(before)
    expect(selected.value.has('a.txt')).toBe(true)
    m.toggle(entry('a.txt'))
    expect(selected.value.has('a.txt')).toBe(false)
  })

  it('selectedEntries 只取当前页的行（别的页残留不会混进来）', () => {
    const { m, selected } = make([entry('x'), entry('y')])
    selected.value = new Set(['x', 'hidden-from-other-page'])
    expect(m.selectedEntries.value.map((e) => e.name)).toEqual(['x'])
    expect(m.pageSelectable.value.length).toBe(2)
  })
})

describe('翻页 / 换目录 / 改筛选', () => {
  it('任一依赖变化都清空选择（不留跨页隐形已选项）', async () => {
    const { m, selected, reset } = make()
    selected.value = new Set(['a.txt'])
    reset.value += 1
    await nextTick()
    expect(selected.value.size).toBe(0)
    expect(m.selectedEntries.value).toEqual([])
  })
})

describe('runBatch', () => {
  it('没有选中项直接返回（不发请求、不弹框）', () => {
    const { m, ask } = make()
    m.runBatch('trash')
    m.runBatch('move')
    expect(ask.value).toBeNull()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('移入回收站：paths 来自已选项，成功后提示、清空并重载', async () => {
    vi.mocked(api.post).mockResolvedValue({ op: 'trash', results: [], ok_count: 2, fail_count: 0 })
    const { m, selected, reload } = make()
    selected.value = new Set(['a.txt', 'dir'])
    m.runBatch('trash')
    await vi.waitFor(() => expect(reload).toHaveBeenCalled())

    expect(api.post).toHaveBeenCalledWith(API.files.action(), {
      op: 'trash', paths: ['/srv/a.txt', '/srv/dir'], dest: undefined,
    })
    expect(toast).toHaveBeenCalledWith('已移入回收站（2 项），可在回收站恢复')
    expect(selected.value.size).toBe(0)
  })

  it('移动 / 复制先弹目标目录框，确认后才发请求', async () => {
    vi.mocked(api.post).mockResolvedValue({ op: 'move', results: [], ok_count: 1, fail_count: 0 })
    const { m, selected, ask } = make()
    selected.value = new Set(['a.txt'])

    m.runBatch('move')
    expect(api.post).not.toHaveBeenCalled()
    expect(ask.value).toMatchObject({
      title: '移动到…', value: '/srv', okText: '移动',
    })
    expect(ask.value!.validate!('  ')).toBe('目标目录不能为空')

    await ask.value!.onOk('/dest')
    expect(api.post).toHaveBeenCalledWith(API.files.action(), {
      op: 'move', paths: ['/srv/a.txt'], dest: '/dest',
    })
  })

  it('部分失败：错误条列出前 3 个失败项，且仍清空选择 + 重载', async () => {
    vi.mocked(api.post).mockResolvedValue({
      op: 'copy', ok_count: 1, fail_count: 4,
      results: [
        { path: '/a', ok: true },
        { path: '/b', ok: false, error: '同名已存在' },
        { path: '/c', ok: false, error: '权限不足' },
        { path: '/d', ok: false, error: '目标不可写' },
        { path: '/e', ok: false, error: '不该出现在前三条' },
      ],
    })
    const { m, selected, ask, reload } = make()
    selected.value = new Set(['a.txt'])
    m.runBatch('copy')
    await ask.value!.onOk('/dest')
    await vi.waitFor(() => expect(reload).toHaveBeenCalled())

    expect(m.batchErr.value).toContain('成功 1，失败 4')
    expect(m.batchErr.value).toContain('/b: 同名已存在')
    expect(m.batchErr.value).toContain('/c: 权限不足')
    expect(m.batchErr.value).toContain('/d: 目标不可写')
    expect(m.batchErr.value).not.toContain('/e') // 只列前 3 个失败项
    expect(m.batchBusy.value).toBe(false)
    expect(selected.value.size).toBe(0)
  })

  it('请求失败：错误可见且 busy 复位（按钮不能永久禁用）', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('boom'))
    const { m, selected } = make()
    selected.value = new Set(['a.txt'])
    m.runBatch('trash')
    await vi.waitFor(() => expect(m.batchErr.value).toBe('boom'))
    expect(m.batchBusy.value).toBe(false)
  })
})
