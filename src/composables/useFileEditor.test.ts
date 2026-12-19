/**
 * 文件在线编辑器单测 + 视图接线守卫。
 *
 * 钉住四条「错了会静默走偏」的历史教训：契约只收 PUT（曾写 POST 得 405）、
 * 2MB 截断预览严禁写回（唯一不可逆数据丢失口）、打开竞态、写回乐观锁。
 * 真 composable + mock API 跑动作，纯读源码守卫证明不了这些事件真的落到编辑态。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { ref } from 'vue'
import { joinPath } from '@/composables/filePath'
import type { FileEntry } from '@/composables/useFileTabs'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), put: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { API } = await import('@/api/endpoints')
const { useFileEditor } = await import('./useFileEditor')

const entry = (p: Partial<FileEntry> = {}): FileEntry => ({
  name: 'a.txt', kind: 'file', size: 1, mode: '644', owner: 'u',
  modified: 1234, sensitive: false, ...p,
})

function make(canWrite = true) {
  const error = ref('')
  const reload = vi.fn()
  const m = useFileEditor({
    error,
    currentPath: () => '/home/u',
    canWrite: () => canWrite,
    reload,
  })
  return { m, error, reload }
}

beforeEach(() => { vi.clearAllMocks() })

describe('useFileEditor · 打开', () => {
  it('按规范路径读取，编辑态记住 dir/name/content/mtime/hasMore', async () => {
    vi.mocked(api.get).mockResolvedValue({
      content: 'hello', binary: false, size: 5, has_more: false,
    })
    const { m } = make()
    await m.open(entry())
    expect(api.get).toHaveBeenCalledWith(API.files.read(), {
      params: { path: joinPath('/home/u', 'a.txt') },
    })
    expect(m.editing.value).toEqual({
      dir: '/home/u', name: 'a.txt', content: 'hello', mtime: 1234, hasMore: false,
    })
  })

  it('敏感文件不发请求，错误落在页面级 error', async () => {
    const { m, error } = make()
    await m.open(entry({ sensitive: true }))
    expect(api.get).not.toHaveBeenCalled()
    expect(error.value).toContain('受保护')
    expect(m.editing.value).toBeNull()
  })

  it('二进制文件不进编辑态', async () => {
    vi.mocked(api.get).mockResolvedValue({ content: null, binary: true, size: 9, has_more: false })
    const { m, error } = make()
    await m.open(entry())
    expect(m.editing.value).toBeNull()
    expect(error.value).toContain('二进制')
  })

  it('截断预览（has_more）允许查看，但记下 hasMore 供 save 拦死', async () => {
    vi.mocked(api.get).mockResolvedValue({ content: '前半', binary: false, size: 2, has_more: true })
    const { m } = make()
    await m.open(entry())
    expect(m.editing.value?.hasMore).toBe(true)
  })

  it('竞态：先点 A 再点 B，A 的慢响应不能覆盖 B 的编辑态', async () => {
    let resolveA!: (v: unknown) => void
    vi.mocked(api.get)
      .mockImplementationOnce(() => new Promise(r => { resolveA = r }))
      .mockResolvedValueOnce({ content: 'B', binary: false, size: 1, has_more: false })
    const { m } = make()
    const pa = m.open(entry({ name: 'a.txt' }))
    await m.open(entry({ name: 'b.txt', modified: 999 }))
    resolveA({ content: 'A', binary: false, size: 1, has_more: false })
    await pa
    expect(m.editing.value?.name).toBe('b.txt')
    expect(m.editing.value?.content).toBe('B')
  })

  it('cancelOpen 后到达的响应被丢弃（切/关标签收起浮层）', async () => {
    let resolveIt!: (v: unknown) => void
    vi.mocked(api.get).mockImplementationOnce(() => new Promise(r => { resolveIt = r }))
    const { m } = make()
    const p = m.open(entry())
    m.cancelOpen()
    resolveIt({ content: 'late', binary: false, size: 4, has_more: false })
    await p
    expect(m.editing.value).toBeNull()
  })
})

describe('useFileEditor · 保存', () => {
  async function opened(m: ReturnType<typeof make>['m']) {
    vi.mocked(api.get).mockResolvedValue({ content: 'new', binary: false, size: 3, has_more: false })
    await m.open(entry())
    vi.mocked(api.get).mockClear()
  }

  it('用 PUT（非 POST）写回，带规范路径、内容与 expect_mtime 乐观锁', async () => {
    const { m, reload } = make()
    await opened(m)
    await m.save()
    expect(api.put).toHaveBeenCalledWith(API.files.write(), {
      path: joinPath('/home/u', 'a.txt'),
      content: 'new',
      expect_mtime: 1234,
    })
    expect(toast).toHaveBeenCalledWith('已保存 a.txt')
    expect(m.editing.value).toBeNull()
    expect(reload).toHaveBeenCalled()
  })

  it('2MB 截断预览严禁写回：不发请求、保留编辑态、给出不可逆风险文案', async () => {
    vi.mocked(api.get).mockResolvedValue({ content: '前半', binary: false, size: 2, has_more: true })
    const { m, error, reload } = make()
    await m.open(entry())
    await m.save()
    expect(api.put).not.toHaveBeenCalled()
    expect(error.value).toContain('2MB')
    expect(error.value).toContain('禁止')
    expect(m.editing.value).not.toBeNull()   // 不悄悄关掉，让用户知道发生了什么
    expect(reload).not.toHaveBeenCalled()
  })

  it('只读账号再兜一道：绕过按钮直接 save 也被拦', async () => {
    const { m, error } = make(false)
    await opened(m)
    await m.save()
    expect(api.put).not.toHaveBeenCalled()
    expect(error.value).toContain('无文件写入权限')
  })

  it('写回失败写 error 且保留编辑态（用户没丢已改内容）', async () => {
    vi.mocked(api.put).mockRejectedValue(new Error('文件被他人修改'))
    const { m, error, reload } = make()
    await opened(m)
    await m.save()
    expect(error.value).toBe('文件被他人修改')
    expect(m.editing.value).not.toBeNull()
    expect(reload).not.toHaveBeenCalled()
  })

  it('没打开文件时 save 是空操作', async () => {
    const { m } = make()
    await m.save()
    expect(api.put).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })
})

describe('FilesView · 编辑器接线守卫', () => {
  const SRC = readFileSync(new URL('../views/FilesView.vue', import.meta.url), 'utf8')
  const SCRIPT = SRC.slice(0, SRC.indexOf('\n<template>'))
    .replace(/^[ \t]*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  const TEMPLATE = SRC.slice(SRC.indexOf('<template>'), SRC.lastIndexOf('</template>'))
  const count = (s: string, needle: string) => s.split(needle).length - 1

  it('编辑器只从 useFileEditor 接线一次，视图不再另写一份', () => {
    expect(count(SCRIPT, 'useFileEditor(')).toBe(1)
    for (const needle of [
      'let openSeq', 'function cancelOpen(', 'async function open(', 'async function save(',
      'API.files.read()', 'API.files.write()',
    ]) expect(SCRIPT, needle).not.toContain(needle)
    // 切/关标签仍收起编辑器与浮层（resetTransient 是导航守卫依赖的落点）
    expect(SCRIPT).toContain('cancelOpen(); editing.value = null')
    expect(SCRIPT).toContain('currentPath: () => path.value')
    expect(SCRIPT).toContain('canWrite: () => canWrite.value')
    expect(SCRIPT).toContain('reload: () => load()')
  })

  it('模板仍绑定同一批编辑器名字', () => {
    for (const needle of [
      'v-if="editing"', 'v-model="editing.content"', '@click="save"',
      '@click="cancelOpen(); editing = null"', 'open(e)',
    ]) expect(TEMPLATE, needle).toContain(needle)
  })
})
