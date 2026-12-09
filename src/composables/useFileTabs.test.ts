/**
 * 文件页多标签状态（从 FilesView 抽离）。
 *
 * 钉住「每标签一份状态」与「切/关标签收起旧浮层」：这些错了页面不报错，
 * 只是切回来发现勾选/筛选串了，或保存落到了旧目录。
 */
import { describe, it, expect, vi } from 'vitest'
import { useFileTabs, makeTab } from './useFileTabs'

function setup(defaultRoot = () => '/home', allowed: (p: string) => boolean = () => true) {
  const reload = vi.fn()
  const onDeactivate = vi.fn()
  const m = useFileTabs({ defaultRoot, isAllowed: allowed, reload, onDeactivate })
  return { m, reload, onDeactivate }
}

describe('makeTab', () => {
  it('默认状态：未选、名称升序、不显示隐藏项、无筛选', () => {
    const t = makeTab('/srv')
    expect(t).toMatchObject({
      path: '/srv', entries: [], loading: false, error: '', truncated: false,
      sortBy: 'name', sortDir: 'asc', showHidden: false, seq: 0, filter: '',
    })
    expect(t.selected.size).toBe(0)
    expect(t.id).toMatch(/^t/)
  })
})

describe('初始标签', () => {
  it('落点来自 defaultRoot（不是写死 /）', () => {
    const { m } = setup(() => '/home/alice')
    expect(m.tabs.value).toHaveLength(1)
    expect(m.activeTab.value.path).toBe('/home/alice')
    expect(m.path.value).toBe('/home/alice')
  })
})

describe('openTab', () => {
  it('合法时沿用当前目录，追加并激活新标签，且触发无参重载', () => {
    const { m, reload } = setup()
    m.path.value = '/home/alice/docs'
    m.openTab()
    expect(m.tabs.value).toHaveLength(2)
    expect(m.activeId.value).toBe(m.tabs.value[1].id)
    expect(m.activeTab.value.path).toBe('/home/alice/docs')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('当前路径越界（错误态）时回落到默认授权根，不把越界目录传染给新标签', () => {
    const { m } = setup(() => '/home', (p) => p === '/home' || p === '/home/alice')
    m.path.value = '/etc'
    m.openTab()
    expect(m.activeTab.value.path).toBe('/home')
  })
})

describe('switchTab', () => {
  it('切到另一标签并收起浮层；重复点当前标签不触发', () => {
    const { m, onDeactivate } = setup()
    m.openTab()
    const [a, b] = m.tabs.value
    m.switchTab(a.id)
    expect(m.activeId.value).toBe(a.id)
    expect(onDeactivate).toHaveBeenCalledTimes(1)

    m.switchTab(a.id)
    expect(onDeactivate).toHaveBeenCalledTimes(1)
    expect(b.id).not.toBe(a.id)
  })
})

describe('closeTab', () => {
  it('至少保留一个标签', () => {
    const { m, onDeactivate } = setup()
    m.closeTab(m.tabs.value[0].id)
    expect(m.tabs.value).toHaveLength(1)
    expect(onDeactivate).not.toHaveBeenCalled()
  })

  it('关闭非激活标签：激活项与浮层都不动', () => {
    const { m, onDeactivate } = setup()
    m.openTab()
    const [a, b] = m.tabs.value
    // 当前是 b；关 a
    m.closeTab(a.id)
    expect(m.tabs.value.map((t) => t.id)).toEqual([b.id])
    expect(m.activeId.value).toBe(b.id)
    expect(onDeactivate).not.toHaveBeenCalled()
  })

  it('关闭激活标签：回到左侧相邻标签并收起浮层', () => {
    const { m, onDeactivate } = setup()
    m.openTab()
    m.openTab()
    const [, b, c] = m.tabs.value
    expect(m.activeId.value).toBe(c.id)
    m.closeTab(c.id)
    expect(m.activeId.value).toBe(b.id)
    expect(onDeactivate).toHaveBeenCalledTimes(1)
  })

  it('关闭第 0 个激活标签：回落到新的第 0 个', () => {
    const { m, onDeactivate } = setup()
    m.openTab()
    const [a, b] = m.tabs.value
    m.switchTab(a.id)
    m.closeTab(a.id)
    expect(m.activeId.value).toBe(b.id)
    expect(onDeactivate).toHaveBeenCalledTimes(2) // switch + close
  })
})

describe('每标签状态独立', () => {
  it('切标签后路径 / 勾选 / 筛选互不串', () => {
    const { m } = setup()
    const a = m.tabs.value[0]
    m.path.value = '/a'
    m.filterQuery.value = 'log'
    m.selected.value = new Set(['x'])

    m.openTab()
    expect(m.path.value).toBe('/a')
    m.path.value = '/b'
    m.filterQuery.value = 'tmp'
    m.selected.value = new Set(['y'])

    m.switchTab(a.id)
    expect(m.path.value).toBe('/a')
    expect(m.filterQuery.value).toBe('log')
    expect([...m.selected.value]).toEqual(['x'])
  })
})

describe('setShowHidden', () => {
  it('写入当前标签并重载', () => {
    const { m, reload } = setup()
    m.setShowHidden(true)
    expect(m.showHidden.value).toBe(true)
    expect(m.tabs.value[0].showHidden).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
