// @vitest-environment jsdom
/**
 * 文件页剪贴板（复制 / 剪切 / 粘贴）与「复制路径」。
 *
 * 重点钉三件事：敏感条目不进剪贴板、同目录粘贴不发请求、剪切成功才清空。
 * 这三条错了界面都照样「看起来正常」，只有用户在真机上丢文件/反复粘贴时才发现。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import type { FileEntry } from './useFileTabs'

vi.mock('@/api/client', () => ({
  api: { post: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { copyText, useFileClipboard } = await import('./useFileClipboard')
const { API } = await import('@/api/endpoints')

const entry = (name: string, over: Partial<FileEntry> = {}): FileEntry => ({
  name, kind: 'file', size: 1, mode: '644', owner: 'root', modified: 0, sensitive: false, ...over,
})

function make(current = '/srv') {
  const batchErr = ref('')
  const reload = vi.fn(async () => {})
  const m = useFileClipboard({
    currentPath: () => current,
    full: (n) => `${current}/${n}`,
    batchErr,
    reload,
  })
  return { m, batchErr, reload }
}

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { vi.unstubAllGlobals() })

describe('复制 / 剪切', () => {
  it('复制记录完整路径与条数，提示到目标目录粘贴', () => {
    const { m } = make()
    m.copyEntries([entry('a.txt'), entry('d', { kind: 'dir' })])
    expect(m.clip.value).toEqual({
      mode: 'copy',
      items: [
        { name: 'a.txt', path: '/srv/a.txt', kind: 'file' },
        { name: 'd', path: '/srv/d', kind: 'dir' },
      ],
    })
    expect(m.clipCount.value).toBe(2)
    expect(toast).toHaveBeenCalledWith('已复制 2 项，到目标目录右键粘贴')
  })

  it('剪切记 mode=cut', () => {
    const { m } = make()
    m.cutEntries([entry('a.txt')])
    expect(m.clip.value?.mode).toBe('cut')
    expect(toast).toHaveBeenCalledWith('已剪切 1 项，到目标目录右键粘贴')
  })

  it('敏感条目被过滤；全是敏感项时剪贴板保持不变', () => {
    const { m } = make()
    m.copyEntries([entry('secret', { sensitive: true })])
    expect(m.clip.value).toBeNull()
    m.copyEntries([entry('ok'), entry('secret', { sensitive: true })])
    expect(m.clip.value?.items.map((i) => i.name)).toEqual(['ok'])
  })
})

describe('粘贴', () => {
  it('剪贴板为空：不发请求', async () => {
    const { m } = make()
    await m.pasteEntries('/dest')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('目录不能粘贴到自身或子目录（避免递归自我复制）', async () => {
    const { m, batchErr } = make()
    m.copyEntries([entry('d', { kind: 'dir' })])
    await m.pasteEntries('/srv/d/sub')
    await m.pasteEntries('/srv/d')
    expect(api.post).not.toHaveBeenCalled()
    expect(batchErr.value).toContain('自身或子目录')
  })

  it('同目录粘贴：不发请求，直接说明原因', async () => {
    const { m, batchErr } = make()
    m.copyEntries([entry('a.txt')])
    await m.pasteEntries('/srv')
    expect(api.post).not.toHaveBeenCalled()
    expect(batchErr.value).toContain('同名文件不会被覆盖')
  })

  it('复制粘贴成功：op=copy、保留剪贴板（可继续往别处粘贴）', async () => {
    vi.mocked(api.post).mockResolvedValue({ ok_count: 1, fail_count: 0, results: [] })
    const { m, reload } = make()
    m.copyEntries([entry('a.txt')])
    await m.pasteEntries('/dest')

    expect(api.post).toHaveBeenCalledWith(API.files.action(), {
      op: 'copy', paths: ['/srv/a.txt'], dest: '/dest',
    })
    expect(toast).toHaveBeenCalledWith('已复制 1 项')
    expect(m.clip.value?.mode).toBe('copy')
    expect(reload).toHaveBeenCalled()
  })

  it('剪切粘贴全部成功：清空剪贴板', async () => {
    vi.mocked(api.post).mockResolvedValue({ ok_count: 1, fail_count: 0, results: [] })
    const { m } = make()
    m.cutEntries([entry('a.txt')])
    await m.pasteEntries('/dest')
    expect(api.post).toHaveBeenCalledWith(API.files.action(), {
      op: 'move', paths: ['/srv/a.txt'], dest: '/dest',
    })
    expect(m.clip.value).toBeNull()
  })

  it('部分失败：错误条只列前 3 项，剪切剪贴板保留（便于重试）', async () => {
    vi.mocked(api.post).mockResolvedValue({
      ok_count: 1, fail_count: 4,
      results: [
        { path: '/b', ok: false, error: '同名已存在' },
        { path: '/c', ok: false, error: '权限不足' },
        { path: '/d', ok: false, error: '目标不可写' },
        { path: '/e', ok: false, error: '不该出现' },
      ],
    })
    const { m, batchErr } = make()
    m.cutEntries([entry('a.txt')])
    await m.pasteEntries('/dest')
    expect(batchErr.value).toContain('成功 1，失败 4')
    expect(batchErr.value).toContain('/b: 同名已存在')
    expect(batchErr.value).not.toContain('/e')
    expect(m.clip.value?.mode).toBe('cut')
  })

  it('请求失败：错误落 batchErr 且 busy 复位', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('boom'))
    const { m, batchErr } = make()
    m.copyEntries([entry('a.txt')])
    await m.pasteEntries('/dest')
    expect(batchErr.value).toBe('boom')
    expect(m.clipBusy.value).toBe(false)
  })
})

describe('copyText', () => {
  it('Clipboard API 可用时写入成功', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    expect(await copyText('/srv/a.txt')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('/srv/a.txt')
  })

  it('无 Clipboard API 时走 execCommand 兜底', async () => {
    vi.stubGlobal('navigator', {})
    const original = document.execCommand
    document.execCommand = vi.fn(() => true)
    try {
      expect(await copyText('/srv/a.txt')).toBe(true)
      expect(document.execCommand).toHaveBeenCalledWith('copy')
    } finally {
      document.execCommand = original
    }
  })

  it('两种方式都失败：返回 false（调用方据此提示手动复制）', async () => {
    vi.stubGlobal('navigator', {})
    const original = document.execCommand
    document.execCommand = vi.fn(() => false)
    try {
      expect(await copyText('/srv/a.txt')).toBe(false)
    } finally {
      document.execCommand = original
    }
  })
})
