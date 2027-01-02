/**
 * 概览「本机便签」状态（从 DashboardView 抽离的样板）。
 *
 * 钉住失败可见性与删除的本地收编：这两处错了页面不报错——加载失败只剩空白、
 * 删除失败便签却消失，用户以为已删掉。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ServerNote } from '@/api/types'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn(), toastError: vi.fn() }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useServerNotes } = await import('./useServerNotes')
const { API } = await import('@/api/endpoints')

const NOTE = (id: number, content: string): ServerNote =>
  ({ id, content, updated_at: Math.floor(Date.now() / 1000) })

beforeEach(() => {
  vi.clearAllMocks()
})

describe('loadNotes', () => {
  it('成功：写入列表并清空错误', async () => {
    vi.mocked(api.get).mockResolvedValue([NOTE(1, 'a')])
    const m = useServerNotes(() => true)
    await m.loadNotes()
    expect(m.notes.value).toEqual([NOTE(1, 'a')])
    expect(m.noteErr.value).toBe('')
    expect(m.noteLoaded.value).toBe(true)
  })

  it('失败：错误可见且仍标记已加载（不无限骨架）', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('boom'))
    const m = useServerNotes(() => true)
    await m.loadNotes()
    expect(m.noteErr.value).toBe('boom')
    expect(m.noteLoaded.value).toBe(true)
  })
})

describe('saveNew / saveNote', () => {
  it('新增后重新加载列表并收起编辑行', async () => {
    vi.mocked(api.post).mockResolvedValue({})
    vi.mocked(api.get).mockResolvedValue([NOTE(2, 'new')])
    const m = useServerNotes(() => true)
    m.adding.value = true
    await m.saveNew('new')
    expect(api.post).toHaveBeenCalledWith(API.server.notes(), { content: 'new' })
    expect(m.notes.value).toHaveLength(1)
    expect(m.adding.value).toBe(false)
  })

  it('保存既有便签：本地同步内容与时间，不整表重载', async () => {
    vi.mocked(api.get).mockResolvedValue([NOTE(1, 'old')])
    const m = useServerNotes(() => true)
    await m.loadNotes()
    vi.mocked(api.get).mockClear()
    vi.mocked(api.patch).mockResolvedValue({})
    await m.saveNote(1, 'new')
    expect(api.patch).toHaveBeenCalledWith(API.server.note(1), { content: 'new' })
    expect(m.notes.value[0].content).toBe('new')
    expect(api.get).not.toHaveBeenCalled()
  })
})

describe('doDeleteNote', () => {
  it('成功后本地移除并提示', async () => {
    vi.mocked(api.get).mockResolvedValue([NOTE(1, 'a'), NOTE(2, 'b')])
    const m = useServerNotes(() => true)
    await m.loadNotes()
    vi.mocked(api.del).mockResolvedValue({})
    m.delNote.value = m.notes.value[0]
    m.doDeleteNote()
    expect(api.del).toHaveBeenCalledWith(API.server.note(1))
    await Promise.resolve()
    expect(m.notes.value.map(n => n.id)).toEqual([2])
    expect(toast).toHaveBeenCalledWith('便签已删除')
  })

  it('失败：错误可见、便签保留（不假装删掉了）', async () => {
    vi.mocked(api.get).mockResolvedValue([NOTE(1, 'a')])
    const m = useServerNotes(() => true)
    await m.loadNotes()
    vi.mocked(api.del).mockRejectedValue(new Error('nope'))
    m.delNote.value = m.notes.value[0]
    m.doDeleteNote()
    await Promise.resolve()
    await Promise.resolve()
    expect(m.notes.value.map(n => n.id)).toEqual([1])
    expect(m.noteErr.value).toBe('nope')
  })
})

describe('noteTime', () => {
  it('按相对时间分档，超 30 天交给绝对日期', () => {
    const m = useServerNotes(() => true)
    const now = Math.floor(Date.now() / 1000)
    expect(m.noteTime(now)).toBe('刚刚')
    expect(m.noteTime(now - 120)).toBe('2 分钟前')
    expect(m.noteTime(now - 7200)).toBe('2 小时前')
    expect(m.noteTime(now - 3 * 86400)).toBe('3 天前')
    expect(m.noteTime(now - 40 * 86400)).not.toMatch(/前$/)
  })
})
