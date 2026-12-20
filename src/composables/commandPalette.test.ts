import { describe, it, expect } from 'vitest'
import {
  buildCommands, filterCommands, PALETTE_ACTIONS, type RouteLike,
} from './commandPalette'

const routes: RouteLike[] = [
  { name: 'login', path: '/login', meta: { title: '登录' } },
  { name: 'dashboard', path: '/', meta: { title: '概览' } },
  { name: 'system', path: '/system', meta: { title: '实时趋势' } },
  { name: 'system-pro', path: '/system/pro', meta: { title: '专业快照' } },
  { name: 'logs-audit', path: '/logs/audit', meta: { title: '审计日志' } },
  { name: 'service-detail', path: '/services/:unit', meta: { title: '服务详情' } },
  { name: 'not-found', path: '/:pathMatch(.*)*', meta: { title: '页面不存在' } },
  { path: '/old', redirect: '/' },
]

describe('buildCommands', () => {
  it('只收有名字、有标题、可直达的路由', () => {
    const cmds = buildCommands(routes)
    expect(cmds.map((c) => c.name)).toEqual(['dashboard', 'system', 'system-pro', 'logs-audit'])
    expect(cmds.find((c) => c.name === 'logs-audit')?.path).toBe('/logs/audit')
  })

  it('覆盖 Tab 子路由（侧栏 20 项不足以定位 /logs/audit）', () => {
    expect(buildCommands(routes).some((c) => c.path === '/logs/audit')).toBe(true)
  })
})

describe('filterCommands', () => {
  const cmds = buildCommands(routes)

  it('空查询返回全量（不排序打乱路由顺序）', () => {
    expect(filterCommands(cmds, '  ')).toEqual(cmds)
  })

  it('中文标题与英文路径都能命中', () => {
    expect(filterCommands(cmds, '审计').map((c) => c.name)).toEqual(['logs-audit'])
    expect(filterCommands(cmds, 'audit').map((c) => c.name)).toEqual(['logs-audit'])
    expect(filterCommands(cmds, 'pro').map((c) => c.name)).toEqual(['system-pro'])
  })

  it('空格分词按 AND 匹配', () => {
    expect(filterCommands(cmds, 'system pro').map((c) => c.name)).toEqual(['system-pro'])
    expect(filterCommands(cmds, 'system 不存在')).toEqual([])
  })

  it('标题前缀优先于包含', () => {
    const withMore = [...cmds, { key: '/x', name: 'x', title: '专业版快照', path: '/x' }]
    expect(filterCommands(withMore, '专业')[0].name).toBe('system-pro')
  })
})

/** 动作直达目标页必须在路由表里；这里给最小三页路由。 */
const actionRoutes: RouteLike[] = [
  ...routes,
  { name: 'sites', path: '/sites', meta: { title: '网站' } },
  { name: 'certs', path: '/certs', meta: { title: '证书' } },
  { name: 'backups', path: '/backups', meta: { title: '备份' } },
]

describe('动作直达（J5）', () => {
  it('动作挂在真实存在的目标页上，带独立 key / action / path', () => {
    const cmds = buildCommands(actionRoutes)
    const acts = cmds.filter((c) => c.action)
    expect(acts.map((c) => c.action)).toEqual(PALETTE_ACTIONS.map((a) => a.id))
    expect(acts.map((c) => c.path)).toEqual(['/sites', '/certs', '/backups'])
    // 动作与路由项 path 相同（/sites 出现两次），key 必须唯一，否则 Vue 列表 key 冲突
    expect(new Set(cmds.map((c) => c.key)).size).toBe(cmds.length)
  })

  it('★ 目标页不在路由表里就不给动作（防跳不过去的假入口）', () => {
    // 路由表是唯一事实源：只有 /sites 时，申请证书/新建备份计划不该出现。
    const cmds = buildCommands([...routes, { name: 'sites', path: '/sites', meta: { title: '网站' } }])
    expect(cmds.filter((c) => c.action).map((c) => c.action)).toEqual(['new-site'])
    expect(buildCommands(routes).some((c) => c.action)).toBe(false)
  })

  it('关键词命中：建站 / ssl / 定时 都能搜到对应动作', () => {
    const cmds = buildCommands(actionRoutes)
    expect(filterCommands(cmds, '建站').map((c) => c.action)).toEqual(['new-site'])
    expect(filterCommands(cmds, 'ssl').map((c) => c.action)).toEqual(['issue-cert'])
    expect(filterCommands(cmds, '定时').map((c) => c.action)).toEqual(['new-plan'])
  })

  it('标题命中优先于关键词命中（搜「网站」时网站页排在「新建站点」前）', () => {
    const cmds = filterCommands(buildCommands(actionRoutes), '网站')
    expect(cmds[0].action).toBeUndefined()
    expect(cmds.some((c) => c.action === 'new-site')).toBe(true)
  })

  it('显式传空动作表 = 纯路由模式（旧调用方语义不破）', () => {
    const cmds = buildCommands(actionRoutes, [])
    expect(cmds.length).toBe(7) // 4 条可直达路由 + 3 条动作目标页，动作表为空时只留路由
    expect(cmds.some((c) => c.action)).toBe(false)
  })
})
