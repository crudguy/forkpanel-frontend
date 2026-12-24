// @vitest-environment jsdom
// F-05 / F-09：侧栏、Tab、顶栏、路由守卫必须共用同一套 cap+perm 判据。
// 判据本身用真 Pinia store 测。
import { describe, it, expect } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { capsAllOk } from '@/test/mount'
import { CAP, type CapabilityMap } from '@/api/types'
import { useAuthStore } from '@/stores/auth'
import { NAV_ITEMS } from './navItems'
import { gateForPath, whyDisabledForPath, navGuardDecision } from './navPolicy'

const ALL_PERMS = [
  'system.view', 'system.manage', 'site.view', 'service.view', 'db.view',
  'container.view', 'backup.view', 'file.read', 'firewall.manage',
  'security.manage', 'cron.view', 'task.view', 'log.view', 'audit.view',
  'terminal.manage', 'user.manage', 'settings.manage', 'expose.manage',
]

function store(caps: CapabilityMap = capsAllOk(), perms: string[] = ALL_PERMS) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore()
  auth.capabilities = caps
  auth.me = { user: 'tester', role: 'admin', permissions: perms,
    allowed_roots: ['/'], tier: 'standard' }
  return auth
}

describe('F-05 gateForPath：门控表的结构与回退', () => {
  it('审计 Tab 的门控与 AuditView 页面判据完全同值（不再拿 METRICS_READ 兜底）', () => {
    expect(gateForPath('/logs/audit')).toEqual({ cap: CAP.LOGS_READ, perm: 'audit.view' })
    const auth = store()
    expect(whyDisabledForPath(auth, '/logs/audit')).toBeNull()
    expect(auth.enabled(CAP.LOGS_READ, 'audit.view')).toBe(true)
  })

  it('任务中心 / 通知是面板内建页，cap=null 只判权限点', () => {
    expect(gateForPath('/cron/tasks')).toEqual({ cap: null, perm: 'task.view' })
    expect(gateForPath('/notifications')).toEqual({ cap: null, perm: 'system.view' })
  })

  it('统一日志页各 Tab 的门控与后端 require 对齐，且互不牵连', () => {
    expect(gateForPath('/logs/apps')).toEqual({ cap: CAP.LOGS_READ, perm: 'log.view' })
    expect(gateForPath('/logs/sites')).toEqual({ cap: CAP.LOGS_READ, perm: 'log.view' })
    // WAF 威胁日志读 block_events（后端 site.view），不依赖 logs.read
    expect(gateForPath('/logs/waf')).toEqual({ cap: null, perm: 'site.view' })
    // SSH 登录走 journald 解析：后端同时要求 security.manage + logs.read
    expect(gateForPath('/logs/ssh')).toEqual({ cap: CAP.LOGS_READ, perm: 'security.manage' })

    const auth = store(capsAllOk(), ALL_PERMS.filter((p) => p !== 'site.view'))
    expect(whyDisabledForPath(auth, '/logs/waf')).toBe('权限不足')
    expect(whyDisabledForPath(auth, '/logs')).toBeNull()
  })

  it('动态子路径逐级回退继承父项，未登记路径放行（null）', () => {
    expect(gateForPath('/services/nginx.service')).toEqual({
      cap: CAP.SERVICE_MANAGE, perm: 'service.view',
    })
    expect(gateForPath('/never/heard/of')).toBeNull()
  })

  it('ALWAYS_CAP 不再隐含依赖「指标能力恒 yes」', () => {
    // 指标能力位因故为 no 时，设置/帮助/AI 助手这类无关页面不该一起变灰。
    const caps = capsAllOk({ [CAP.METRICS_READ]: { supported: false, reason: 'binary_missing' } })
    const auth = store(caps)
    expect(whyDisabledForPath(auth, '/settings')).toBeNull()
    expect(whyDisabledForPath(auth, '/help')).toBeNull()
    expect(whyDisabledForPath(auth, '/assistant')).toBeNull()
    // 但真正绑定指标能力的数据展示仍由调用方自己判（healthOk）
    expect(auth.supported(CAP.METRICS_READ)).toBe(false)
  })

  it('NAV_ITEMS 每一条都能被 gateForPath 解释，且恒显项恰好 9 条', () => {
    for (const n of NAV_ITEMS) expect(gateForPath(n.to), n.to).not.toBeNull()
    expect(NAV_ITEMS.filter((n) => gateForPath(n.to)?.cap === null).length).toBe(9)
  })
})

describe('F-05 Tab 与页面判据不再打架', () => {
  it('LOGS_READ 关闭时：审计 Tab 与 AuditView 同时不可用', () => {
    const auth = store(capsAllOk({ [CAP.LOGS_READ]: { supported: false, reason: 'no_log_source' } }))
    expect(whyDisabledForPath(auth, '/logs/audit')).not.toBeNull()
    expect(auth.enabled(CAP.LOGS_READ, 'audit.view')).toBe(false)
    // 系统日志 Tab 也应一起灰（同一能力位）
    expect(whyDisabledForPath(auth, '/logs')).not.toBeNull()
  })

  it('缺 audit.view 时：审计 Tab 灰，系统日志 Tab 仍可见', () => {
    const auth = store(capsAllOk(), ALL_PERMS.filter((p) => p !== 'audit.view'))
    expect(whyDisabledForPath(auth, '/logs/audit')).toBe('权限不足')
    expect(whyDisabledForPath(auth, '/logs')).toBeNull()
  })

  it('缺 task.view 时任务中心 Tab 灰，计划任务 Tab 不受牵连', () => {
    const auth = store(capsAllOk(), ALL_PERMS.filter((p) => p !== 'task.view'))
    expect(whyDisabledForPath(auth, '/cron/tasks')).toBe('权限不足')
    expect(whyDisabledForPath(auth, '/cron')).toBeNull()
  })
})

describe('F-09 路由守卫的纯决策', () => {
  it('有禁用原因 → 重定向到概览', () => {
    expect(navGuardDecision({ capsLoaded: true, toName: 'notifications', why: '权限不足' }))
      .toEqual({ name: 'dashboard' })
  })

  it('能力矩阵未加载 → 放行（否则首屏所有页面都会被误挡）', () => {
    expect(navGuardDecision({ capsLoaded: false, toName: 'settings', why: '当前环境不支持' }))
      .toBe(true)
  })

  it('目标已是概览 → 放行（防无权限时的重定向循环）', () => {
    expect(navGuardDecision({ capsLoaded: true, toName: 'dashboard', why: '权限不足' }))
      .toBe(true)
  })

  it('未登记门控 / 用户确实可达 → 放行', () => {
    expect(navGuardDecision({ capsLoaded: true, toName: 'help', why: null })).toBe(true)
  })

  it('真判据接到决策上：缺 system.view 深链通知页会被挡', () => {
    const auth = store(capsAllOk(), ALL_PERMS.filter((p) => p !== 'system.view'))
    const why = whyDisabledForPath(auth, '/notifications')
    expect(why).toBe('权限不足')
    expect(navGuardDecision({ capsLoaded: true, toName: 'notifications', why }))
      .toEqual({ name: 'dashboard' })
  })
})

describe('F-09 非导航路径不再一律放行', () => {
  it('whyDisabledForPath 对 /notifications 按 system.view 过滤', () => {
    expect(whyDisabledForPath(store(capsAllOk(), ALL_PERMS), '/notifications')).toBeNull()
    expect(whyDisabledForPath(
      store(capsAllOk(), ALL_PERMS.filter((p) => p !== 'system.view')), '/notifications',
    )).toBe('权限不足')
  })
})

/**
 * 菜单门控必须取**该页接口的最小权限**（列表/详情那条 require），
 * 而不是"能写"的权限：写错会把一个已授权的页面整页藏死，且直接进 URL 也会被
 * 路由守卫弹回概览——用户看到的是"这个角色没有这个功能"，而后端明明放行。
 *
 * 三条断言都对着「只读/单 Tab」的真实角色形态，而不是"给全部权限"：
 * 全权限下无论门控写 view 还是 manage 都是绿的，测不出回归。
 */
describe('导航项 perm 与接口最小权限对齐', () => {
  it('只有 service.view → 软件与服务 / 应用 可达（接口列表本就是 service.view）', () => {
    const auth = store(capsAllOk(), ['system.view', 'service.view'])
    expect(whyDisabledForPath(auth, '/services')).toBeNull()
    expect(whyDisabledForPath(auth, '/apps')).toBeNull()
  })

  it('只有 service.view、没有 service.manage 的账号依旧进得去（负向对照：写成 manage 会红）', () => {
    const auth = store(capsAllOk(), ['service.view'])
    expect(auth.can('service.manage')).toBe(false)
    expect(whyDisabledForPath(auth, '/services')).toBeNull()
  })

  it('日志入口对"只有 log.view"与"只有 audit.view"两种角色都可达（两个 Tab 权限不同）', () => {
    expect(whyDisabledForPath(store(capsAllOk(), ['log.view']), '/logs')).toBeNull()
    expect(whyDisabledForPath(store(capsAllOk(), ['audit.view']), '/logs')).toBeNull()
  })

  it('两者都没有 → 日志入口不可达（"任一即可"不能退化成恒可见）', () => {
    expect(whyDisabledForPath(store(capsAllOk(), ['system.view']), '/logs')).toBe('权限不足')
  })

  it('安全页对 firewall.view 与 security.manage 各自可达，「任一即可」不是恒真', () => {
    expect(whyDisabledForPath(store(capsAllOk(), ['firewall.view']), '/firewall')).toBeNull()
    expect(whyDisabledForPath(store(capsAllOk(), ['security.manage']), '/firewall')).toBeNull()
    expect(whyDisabledForPath(store(capsAllOk(), ['site.view']), '/firewall')).toBe('权限不足')
  })

  it('能力位不支持时，"任一即可"页仍先报环境原因（不被权限判断吞掉）', () => {
    const caps = capsAllOk()
    caps[CAP.FIREWALL_MANAGE] = { supported: false, backend: null, reason: 'nft_missing' }
    const why = whyDisabledForPath(store(caps, ['firewall.view']), '/firewall')
    expect(why).toContain('当前环境不支持')
  })
})
