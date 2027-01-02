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

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.get).mockReset()
  vi.mocked(api.put).mockReset()
})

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
      id: joinPath('/home/u', 'a.txt'), dir: '/home/u', name: 'a.txt',
      content: 'hello', original: 'hello', mtime: 1234, hasMore: false,
    })
    expect(m.tabs.value).toHaveLength(1)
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
    const { m, reload } = make()
    await m.open(entry())
    await m.save()
    expect(api.put).not.toHaveBeenCalled()
    expect(m.editError.value).toContain('2MB')
    expect(m.editError.value).toContain('禁止')
    expect(m.editing.value).not.toBeNull()   // 不悄悄关掉，让用户知道发生了什么
    expect(reload).not.toHaveBeenCalled()
  })

  it('只读账号再兜一道：绕过按钮直接 save 也被拦', async () => {
    const { m } = make(false)
    await opened(m)
    await m.save()
    expect(api.put).not.toHaveBeenCalled()
    expect(m.editError.value).toContain('无文件写入权限')
  })

  it('写回失败写弹窗内 editError 且保留编辑态（用户没丢已改内容）', async () => {
    vi.mocked(api.put).mockRejectedValue(new Error('文件被他人修改'))
    const { m, error, reload } = make()
    await opened(m)
    await m.save()
    expect(m.editError.value).toBe('文件被他人修改')
    expect(error.value, '错误必须落在弹窗内，页面级错误条会被遮罩挡住').toBe('')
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

describe('useFileEditor · 多标签与窗口状态', () => {
  it('最小化后打开其他文件追加标签并恢复窗口；切换/关闭标签正确', async () => {
    vi.mocked(api.get)
      .mockResolvedValueOnce({ content: 'A', binary: false, size: 1, has_more: false })
      .mockResolvedValueOnce({ content: 'B', binary: false, size: 1, has_more: false })
    const { m } = make()
    await m.open(entry({ name: 'a.txt' }))
    m.minimize()
    expect(m.minimized.value).toBe(true)
    await m.open(entry({ name: 'b.txt' }))
    expect(m.tabs.value.map((t) => t.name)).toEqual(['a.txt', 'b.txt'])
    expect(m.editing.value?.name).toBe('b.txt')
    expect(m.minimized.value, '打开新文件后应恢复窗口').toBe(false)

    m.activate(joinPath('/home/u', 'a.txt'))
    expect(m.editing.value?.name).toBe('a.txt')
    m.closeTab(joinPath('/home/u', 'a.txt'))
    expect(m.tabs.value.map((t) => t.name)).toEqual(['b.txt'])
    expect(m.editing.value?.name).toBe('b.txt')
  })

  it('同一文件重复打开复用已有标签，不重复请求也不覆盖改动', async () => {
    vi.mocked(api.get).mockResolvedValue({ content: 'A', binary: false, size: 1, has_more: false })
    const { m } = make()
    await m.open(entry())
    const tab = m.editing.value!
    tab.content = 'edited'
    await m.open(entry())
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(m.tabs.value).toHaveLength(1)
    expect(m.editing.value?.content).toBe('edited')
  })

  it('保存只关闭当前标签，其余标签保留并切到相邻项', async () => {
    vi.mocked(api.get)
      .mockResolvedValueOnce({ content: 'A', binary: false, size: 1, has_more: false })
      .mockResolvedValueOnce({ content: 'B', binary: false, size: 1, has_more: false })
    vi.mocked(api.put).mockResolvedValue({})
    const { m, reload } = make()
    await m.open(entry({ name: 'a.txt' }))
    await m.open(entry({ name: 'b.txt' }))
    await m.save()
    expect(m.tabs.value.map((t) => t.name)).toEqual(['a.txt'])
    expect(m.editing.value?.name).toBe('a.txt')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('最大化可切换；cancelOpen 关闭全部标签并复位窗口态', async () => {
    vi.mocked(api.get).mockResolvedValue({ content: 'A', binary: false, size: 1, has_more: false })
    const { m } = make()
    await m.open(entry())
    m.toggleMaximize()
    expect(m.maximized.value).toBe(true)
    m.minimize()
    expect(m.minimized.value).toBe(true)
    m.cancelOpen()
    expect(m.tabs.value).toEqual([])
    expect(m.editing.value).toBeNull()
    expect(m.minimized.value).toBe(false)
    expect(m.maximized.value).toBe(false)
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
    // 切目录页签只收起页面浮层；编辑会话保留（最小化后切目录仍可多标签并存）
    expect(SCRIPT).not.toContain('cancelOpen(); editing.value = null')
    expect(SCRIPT).toMatch(/function resetTransient\(\) \{[\s\S]*?ask\.value = null/)
    expect(SCRIPT).toContain('currentPath: () => path.value')
    expect(SCRIPT).toContain('canWrite: () => canWrite.value')
    expect(SCRIPT).toContain('reload: () => load()')
  })

  it('模板用多标签弹窗编辑器接线，不再在列表下方挂内联卡片', () => {
    for (const needle of [
      '<FileEditorDialog', ':tabs="editTabs"', ':editing="editing"',
      ':can-write="canWrite"', ':edit-error="editError"',
      ':minimized="editorMinimized"', ':maximized="editorMaximized"',
      '@save="save"', '@activate="activateEditTab"', '@close-tab="closeEditTab"',
      '@close-all="cancelOpen"', '@minimize="minimizeEditor"',
      '@restore="restoreEditor"', '@toggle-max="toggleEditorMax"',
      'open(e)',
    ]) expect(TEMPLATE, needle).toContain(needle)
    expect(TEMPLATE, '旧的内联编辑卡片应已移除').not.toContain('class="card editor"')
  })

  it('双击文件行打开弹窗编辑（目录 / 受保护项 / 行内按钮不触发）', () => {
    const m = SCRIPT.match(/function onRowDblclick\([\s\S]*?\n\}/)
    expect(m, 'onRowDblclick 定义缺失').not.toBeNull()
    expect(m![0]).toMatch(/e\.kind !== 'file'/)
    expect(m![0]).toMatch(/e\.sensitive/)
    expect(m![0]).toContain('open(e)')
    expect(TEMPLATE).toContain('@dblclick="onRowDblclick($event, e)"')
  })
})
