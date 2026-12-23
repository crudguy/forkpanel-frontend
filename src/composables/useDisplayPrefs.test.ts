// @vitest-environment jsdom
/**
 * 4 项显示偏好的账号级同步（045；theme 已于 2026-12-23 摘出改浏览器级）。
 *
 * 这些规则只看代码读不出来、错了也不报错：服务端优先写反 ⇒ 同一浏览器换人登录
 * 继承上一个人的密度 / 列显隐；把 null 当默认值 ⇒ 老用户升级后偏好集体丢失；
 * apply* 误触发 PATCH ⇒ 每次登录把服务端刚下发的值原样写回。逐条钉死。
 * 主题不在此列：未认证态选的主题不得被服务端旧值覆盖（见 theme.ts）。
 *
 * 每个用例都用 resetModules 拿全新模块实例：theme / density / nav / 各表缓存都是
 * 模块级单例，共用会让用例互相污染（尤其是 hidden_cols 的回填断言）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'

vi.mock('@/api/client', () => ({ api: { get: vi.fn(), patch: vi.fn() } }))

// jsdom 不实现 matchMedia；useTablePrefs 在模块初始化时读窄屏断点。
if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (media: string) => ({
      media, matches: false, onchange: null,
      addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {},
      dispatchEvent: () => false,
    }),
  })
}

async function fresh() {
  vi.resetModules()
  const { api } = await import('@/api/client')
  const disp = await import('./useDisplayPrefs')
  const theme = await import('./theme')
  const table = await import('./useTablePrefs')
  const nav = await import('./nav')
  const ctrl = await import('./useTableControls')
  const get = vi.mocked(api.get)
  const patch = vi.mocked(api.patch)
  patch.mockResolvedValue({} as never)
  return { get, patch, disp, theme, table, nav, ctrl }
}

const EMPTY = {
  time_mode: null, theme: null, density: null,
  hidden_cols: {}, page_sizes: {}, nav_collapsed: null, todo_ignores: [],
}

beforeEach(() => {
  localStorage.clear()
})

describe('syncDisplayPrefsFromServer：服务端优先', () => {
  it('服务端有值就覆盖本机（换人登录不继承上一个人的密度/折叠态）；主题不随账号覆盖', async () => {
    const m = await fresh()
    m.theme.setTheme('light') // 登录页刚选的浅色
    m.table.setDensity('comfy')
    m.nav.navCollapsed.value = true
    m.table.writeHiddenCols('sites.main', ['root'])
    m.ctrl.applyPageSize('sites.main', 10)

    m.get.mockResolvedValue({
      ...EMPTY, theme: 'dark', density: 'default', nav_collapsed: false,
      hidden_cols: { 'sites.main': [] }, page_sizes: { 'sites.main': 100 },
    })
    m.disp.setDisplayPrefsEnabled(true)
    await m.disp.syncDisplayPrefsFromServer()

    // 服务端即使带着旧 theme=dark，也不得覆盖登录页选的 light
    expect(m.theme.themeMode.value).toBe('light')
    expect(m.table.useTableDensity().density.value).toBe('default')
    expect(m.nav.navCollapsed.value).toBe(false)
    expect(m.table.readHiddenCols('sites.main')).toEqual([])
    expect(m.ctrl.storedPageSize()['sites.main']).toBe(100)
    // 服务端已下发的 4 个字段一律 apply*，不能原样 PATCH 回去
    expect(m.patch).not.toHaveBeenCalled()
  })

  it('服务端 null 且本机显式选过 → 每个字段回填一次；「全部」档转 all；主题不回填', async () => {
    const m = await fresh()
    m.theme.setTheme('light')
    m.table.setDensity('comfy')
    localStorage.setItem('panel-nav-collapsed', '0') // 明确展开，也是一次表态
    m.nav.navCollapsed.value = false
    m.table.writeHiddenCols('sites.main', ['root'])
    m.ctrl.applyPageSize('sites.main', 'all')

    m.get.mockResolvedValue(EMPTY)
    m.disp.setDisplayPrefsEnabled(true)
    await m.disp.syncDisplayPrefsFromServer()

    expect(m.patch).toHaveBeenCalledWith('/api/v1/user/preferences', { density: 'comfy' })
    expect(m.patch).toHaveBeenCalledWith('/api/v1/user/preferences', { nav_collapsed: false })
    expect(m.patch).toHaveBeenCalledWith('/api/v1/user/preferences', {
      hidden_cols: { 'sites.main': ['root'] },
    })
    expect(m.patch).toHaveBeenCalledWith('/api/v1/user/preferences', {
      page_sizes: { 'sites.main': 'all' },
    })
    expect(m.patch).toHaveBeenCalledTimes(4)
    expect(m.patch).not.toHaveBeenCalledWith('/api/v1/user/preferences', { theme: 'light' })
  })

  it('服务端 null 且本机从未表态 → 不写库（不留一堆等于默认值的记录）', async () => {
    const m = await fresh()
    m.get.mockResolvedValue(EMPTY)
    m.disp.setDisplayPrefsEnabled(true)
    await m.disp.syncDisplayPrefsFromServer()
    expect(m.patch).not.toHaveBeenCalled()
  })

  it('拉取失败向上抛，由 auth 降级为「沿用本机设置」并留 warn', async () => {
    const m = await fresh()
    m.get.mockRejectedValue(new Error('boom'))
    m.disp.setDisplayPrefsEnabled(true)
    await expect(m.disp.syncDisplayPrefsFromServer()).rejects.toThrow('boom')
  })
})

describe('用户操作写回服务端', () => {
  it('未登录时 setter 只写本机，不发 PATCH；主题无论登录与否都不发', async () => {
    const m = await fresh()
    m.disp.setDisplayPrefsEnabled(true) // 即使登录态，主题也不产生请求
    m.theme.setTheme('light')
    expect(m.patch).not.toHaveBeenCalled()

    m.disp.setDisplayPrefsEnabled(false)
    m.table.setDensity('comfy')
    m.nav.toggleNav()
    m.table.useTableCols('t').toggle('x')
    m.ctrl.useTableControls({ rows: ref([1, 2]), persistKey: 't' }).changeSize(10)

    expect(m.theme.themeMode.value).toBe('light')
    expect(m.table.useTableDensity().density.value).toBe('comfy')
    expect(m.nav.navCollapsed.value).toBe(true)
    expect(m.table.readHiddenCols('t')).toEqual(['x'])
    expect(m.ctrl.storedPageSize().t).toBe(10)
    expect(m.patch).not.toHaveBeenCalled()
  })

  it('登录后 4 类 setter 各自 PATCH；列/页大小发整张 map（后端按字段整列替换）', async () => {
    const m = await fresh()
    m.disp.setDisplayPrefsEnabled(true)
    // 先铺服务端快照：两张表的偏好都在，改其中一张不能把另一张冲掉
    m.table.applyHiddenCols('a', ['x'])
    m.table.applyHiddenCols('b', ['y'])
    m.ctrl.applyPageSize('a', 10)
    m.ctrl.applyPageSize('b', 20)

    m.theme.setTheme('system')
    expect(m.patch).not.toHaveBeenCalled() // 主题不写服务端

    m.table.setDensity('compact')
    expect(m.patch).toHaveBeenLastCalledWith('/api/v1/user/preferences', { density: 'compact' })

    m.nav.toggleNav()
    expect(m.patch).toHaveBeenLastCalledWith('/api/v1/user/preferences', { nav_collapsed: true })

    m.table.useTableCols('a').toggle('z')
    expect(m.patch).toHaveBeenLastCalledWith('/api/v1/user/preferences', {
      hidden_cols: { a: ['x', 'z'], b: ['y'] },
    })

    m.ctrl.useTableControls({ rows: ref([1, 2]), persistKey: 'a' }).changeSize(50)
    expect(m.patch).toHaveBeenLastCalledWith('/api/v1/user/preferences', {
      page_sizes: { a: 50, b: 20 },
    })
  })

  it('登出后关掉出口：此后改显示偏好不再请求服务端', async () => {
    const m = await fresh()
    m.disp.setDisplayPrefsEnabled(true)
    m.table.setDensity('comfy')
    expect(m.patch).toHaveBeenCalledTimes(1)

    m.disp.setDisplayPrefsEnabled(false)
    m.table.setDensity('compact')
    expect(m.patch).toHaveBeenCalledTimes(1)
    expect(m.table.useTableDensity().density.value).toBe('compact')
  })

  it('非法密度 / 越界页大小不产生 PATCH（脏值不写库）', async () => {
    const m = await fresh()
    m.disp.setDisplayPrefsEnabled(true)
    m.table.setDensity('huge' as never)
    m.ctrl.useTableControls({ rows: ref([1]), persistKey: 't' }).changeSize(7)
    expect(m.patch).not.toHaveBeenCalled()
  })
})
