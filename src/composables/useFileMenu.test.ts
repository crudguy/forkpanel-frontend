// @vitest-environment jsdom
/**
 * 文件页右键 / 「更多」菜单的菜单项规则。
 *
 * 钉住的是「谁能看到哪些操作」：漏掉 canWrite 会让只读账号看到剪切/删除，
 * 漏掉 sensitive 会让受保护文件出现可点入口——界面上都正常，只有点下去才报错。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { buildFileMenu, useFileMenu } from './useFileMenu'
import type { FileEntry } from './useFileTabs'

const entry = (name: string, over: Partial<FileEntry> = {}): FileEntry => ({
  name, kind: 'file', size: 1, mode: '644', owner: 'root', modified: 0, sensitive: false, ...over,
})
const ids = (items: ReturnType<typeof buildFileMenu>) =>
  items.filter((i) => !i.sep).map((i) => i.id)

beforeEach(() => { vi.clearAllMocks(); document.body.innerHTML = '' })

describe('buildFileMenu · 条目行', () => {
  it('单个文件：下载/编辑/复制/剪切/重命名/权限/复制路径/属性/删除', () => {
    const items = buildFileMenu(
      { kind: 'row', entry: entry('a.txt'), entries: [entry('a.txt')] }, true, 0,
    )
    expect(ids(items)).toEqual([
      'download', 'edit', 'copy', 'cut', 'rename', 'chmod', 'copyPath', 'props', 'delete',
    ])
  })

  it('目录：给「打开」；剪贴板非空时再多一个「粘贴到此处」', () => {
    const dir = entry('logs', { kind: 'dir' })
    const items = buildFileMenu({ kind: 'row', entry: dir, entries: [dir] }, true, 2)
    expect(ids(items)).toEqual(['open', 'paste', 'copy', 'cut', 'rename', 'chmod', 'copyPath', 'props', 'delete'])
    expect(items.find((i) => i.id === 'paste')?.label).toBe('粘贴到此处（2 项）')
  })

  it('只读账号：剪切/编辑/重命名/权限/删除全部不出现', () => {
    const items = buildFileMenu(
      { kind: 'row', entry: entry('a.txt'), entries: [entry('a.txt')] }, false, 1,
    )
    expect(ids(items)).toEqual(['download', 'copy', 'copyPath', 'props'])
  })

  it('受保护条目只给元数据操作（复制路径 / 属性）', () => {
    const secret = entry('shadow', { sensitive: true })
    const items = buildFileMenu({ kind: 'row', entry: secret, entries: [secret] }, true, 3)
    expect(ids(items)).toEqual(['copyPath', 'props'])
  })

  it('多选：复制/剪切/复制多个路径/删除 N 项；不出现单条目的重命名等', () => {
    const a = entry('a')
    const b = entry('b')
    const items = buildFileMenu({ kind: 'row', entry: b, entries: [a, b] }, true, 0)
    expect(ids(items)).toEqual(['copy', 'cut', 'copyPath', 'delete'])
    expect(items.find((i) => i.id === 'delete')?.label).toBe('删除 2 项')
    expect(items.find((i) => i.id === 'copyPath')?.label).toBe('复制 2 个路径')
  })
})

describe('buildFileMenu · 空白区', () => {
  it('可写 + 剪贴板为空：粘贴置灰，另有新建/上传/刷新/复制当前路径', () => {
    const items = buildFileMenu({ kind: 'blank' }, true, 0)
    expect(ids(items)).toEqual(['paste', 'mkdir', 'upload', 'refresh', 'copyPath'])
    expect(items.find((i) => i.id === 'paste')).toMatchObject({ disabled: true, label: '粘贴' })
  })

  it('剪贴板非空：粘贴显示数量且可点', () => {
    const items = buildFileMenu({ kind: 'blank' }, true, 3)
    expect(items.find((i) => i.id === 'paste')).toMatchObject({
      disabled: false, label: '粘贴（3 项）',
    })
  })

  it('只读账号不出现粘贴/新建/上传', () => {
    expect(ids(buildFileMenu({ kind: 'blank' }, false, 2))).toEqual(['refresh', 'copyPath'])
  })
})

describe('useFileMenu', () => {
  it('openMenu 生成菜单项并记录锚点；closeMenu 收起', () => {
    const box = ref<HTMLElement | null>(null)
    const m = useFileMenu({ canWrite: () => true, clipCount: () => 0, menuBox: box })
    const row = entry('a.txt')
    m.openMenu({ kind: 'row', entry: row, entries: [row] }, 12, 34)
    expect(m.menuOpen.value).toBe(true)
    expect(m.isRowFor('a.txt')).toBe(true)
    expect(m.isRowFor('other')).toBe(false)
    expect(m.menuItems.value.some((i) => i.id === 'copy')).toBe(true)
    m.closeMenu()
    expect(m.menuOpen.value).toBe(false)
  })

  it('打开后聚焦第一项，方向键在可点项之间移动（跳过 disabled）', async () => {
    const box = document.createElement('div')
    box.innerHTML =
      '<button role="menuitem">a</button>' +
      '<button role="menuitem" disabled>b</button>' +
      '<button role="menuitem">c</button>'
    document.body.appendChild(box)
    const boxRef = ref<HTMLElement | null>(box)
    const m = useFileMenu({ canWrite: () => true, clipCount: () => 0, menuBox: boxRef })
    m.openMenu({ kind: 'blank' }, 10, 10)
    await nextTick()
    await nextTick()
    const [a, , c] = Array.from(box.querySelectorAll('button'))
    expect(document.activeElement).toBe(a)

    m.onMenuKeydown(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    expect(document.activeElement).toBe(c)
    m.onMenuKeydown(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
    expect(document.activeElement).toBe(a)

    m.onMenuKeydown(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(m.menuOpen.value).toBe(false)
  })

  it('右下角打开时菜单位置被夹回视口内', async () => {
    const boxRef = ref<HTMLElement | null>(document.createElement('div'))
    const m = useFileMenu({ canWrite: () => true, clipCount: () => 0, menuBox: boxRef })
    m.openMenu({ kind: 'blank' }, 9999, 9999)
    await nextTick()
    expect(m.menuX.value).toBeLessThan(9999)
    expect(m.menuY.value).toBeLessThan(9999)
  })
})
