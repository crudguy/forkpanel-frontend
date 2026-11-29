import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { deriveTodos, CERT_DANGER_DAYS, CERT_WARN_DAYS, BACKUP_STALE_HOURS, type TodosInput } from './dashboardTodos'

const NOW = 1_700_000_000

/** 全「无问题 + 数据齐」的底稿，各用例只覆盖要测的那一维。 */
function base(): TodosInput {
  return {
    certsReady: true, certs: [],
    backupsReady: true, backups: [],
    servicesReady: true, failedServices: 0,
    sitesReady: true, sites: [],
    mfaEnabled: true,
    now: NOW,
  }
}

describe('deriveTodos · 证书', () => {
  it('临近到期产生待办，且危险优先于警告', () => {
    const i = base()
    i.certs = [
      { id: 1, domain: 'warn.example.com', days_left: 20 },
      { id: 2, domain: 'bad.example.com', days_left: 3 },
      { id: 3, domain: 'ok.example.com', days_left: 90 },
    ]
    const todos = deriveTodos(i)
    expect(todos.map(t => t.id)).toEqual(['cert-2', 'cert-1'])
    expect(todos[0].level).toBe('danger')
    expect(todos[0].message).toContain('仅剩 3 天')
    expect(todos[1].level).toBe('warn')
    expect(todos[1].to).toBe('/certs')
  })

  it('边界：恰好 7 天为危险、30 天为警告、31 天不报', () => {
    const i = base()
    i.certs = [
      { id: 1, domain: 'a', days_left: CERT_DANGER_DAYS },
      { id: 2, domain: 'b', days_left: CERT_WARN_DAYS },
      { id: 3, domain: 'c', days_left: CERT_WARN_DAYS + 1 },
    ]
    expect(deriveTodos(i).map(t => t.level)).toEqual(['danger', 'warn'])
  })

  it('已过期证书告警，days_left 为 null（未知）不报警', () => {
    const i = base()
    i.certs = [
      { id: 1, domain: 'expired', days_left: -2 },
      { id: 2, domain: 'unknown', days_left: null },
    ]
    const todos = deriveTodos(i)
    expect(todos).toHaveLength(1)
    expect(todos[0].message).toContain('已过期')
  })

  it('证书未抓完/抓取失败时不产生条目（不把"没数据"报成"没问题"）', () => {
    const i = base()
    i.certsReady = false
    i.certs = [{ id: 1, domain: 'x', days_left: 1 }]
    expect(deriveTodos(i)).toHaveLength(0)
  })
})

describe('deriveTodos · 备份', () => {
  it('失败/部分成功为危险，含远端失败文案', () => {
    const i = base()
    i.backups = [
      { id: 1, kind: 'panel', last_result: 'fail', last_run_at: NOW - 10, enabled: true },
      { id: 2, kind: 'site', last_result: 'partial', last_run_at: NOW - 10, enabled: true },
    ]
    const todos = deriveTodos(i)
    expect(todos.map(t => t.level)).toEqual(['danger', 'danger'])
    expect(todos[0].message).toContain('失败')
    expect(todos[1].message).toContain('远端失败')
  })

  it('超期阈值边界：恰好 48h 不报，超过才报', () => {
    const i = base()
    i.backups = [
      { id: 1, kind: 'panel', last_result: 'ok', last_run_at: NOW - BACKUP_STALE_HOURS * 3600, enabled: true },
      { id: 2, kind: 'site', last_result: 'ok', last_run_at: NOW - BACKUP_STALE_HOURS * 3600 - 1, enabled: true },
    ]
    const todos = deriveTodos(i)
    expect(todos.map(t => t.id)).toEqual(['backup-2'])
    expect(todos[0].level).toBe('warn')
  })

  it('从未运行报警告；停用的计划不报', () => {
    const i = base()
    i.backups = [
      { id: 1, kind: 'panel', last_result: null, last_run_at: null, enabled: true },
      { id: 2, kind: 'site', last_result: null, last_run_at: null, enabled: false },
    ]
    const todos = deriveTodos(i)
    expect(todos).toHaveLength(1)
    expect(todos[0].message).toContain('从未运行')
  })

  it('备份未抓完时不产生条目', () => {
    const i = base()
    i.backupsReady = false
    i.backups = [{ id: 1, kind: 'panel', last_result: 'fail', last_run_at: 0, enabled: true }]
    expect(deriveTodos(i)).toHaveLength(0)
  })

  it('同类同状态的多条计划聚合成一条，文案带数量（避免重复文案）', () => {
    const i = base()
    i.backups = [
      { id: 1, kind: 'panel', last_result: null, last_run_at: null, enabled: true },
      { id: 2, kind: 'panel', last_result: null, last_run_at: null, enabled: true },
      { id: 3, kind: 'site', last_result: null, last_run_at: null, enabled: true },
    ]
    const todos = deriveTodos(i)
    expect(todos).toHaveLength(2)
    expect(todos[0].message).toContain('2 个面板数据计划')
    expect(todos[0].id).toBe('backup-1')
    expect(todos[1].message).toContain('站点文件备份从未运行')
  })
})

describe('deriveTodos · 服务 / WAF / MFA', () => {
  it('异常服务直达「失败筛选」URL', () => {
    const i = base()
    i.failedServices = 2
    const [t] = deriveTodos(i)
    expect(t.id).toBe('svc-failed')
    expect(t.level).toBe('danger')
    expect(t.to).toBe('/services/units?filter=failed')
  })

  it('服务未抓完时不报（不把加载失败当成 0 个异常）', () => {
    const i = base()
    i.servicesReady = false
    i.failedServices = 9
    expect(deriveTodos(i)).toHaveLength(0)
  })

  it('已部署站点未开 WAF 才报；零站点 / 全开 / 未部署都不报', () => {
    const i = base()
    i.sites = [{ deployed: true, waf_enabled: false }, { deployed: false, waf_enabled: false }]
    const todos = deriveTodos(i)
    expect(todos).toHaveLength(1)
    expect(todos[0].message).toContain('1 个已部署站点未开启 WAF')
    expect(todos[0].to).toBe('/waf')

    i.sites = []
    expect(deriveTodos(i)).toHaveLength(0)
    i.sites = [{ deployed: true, waf_enabled: true }]
    expect(deriveTodos(i)).toHaveLength(0)
    i.sites = [{ deployed: false, waf_enabled: false }]
    expect(deriveTodos(i)).toHaveLength(0)
  })

  it('站点未抓完时不报', () => {
    const i = base()
    i.sitesReady = false
    i.sites = [{ deployed: true, waf_enabled: false }]
    expect(deriveTodos(i)).toHaveLength(0)
  })

  it('MFA：false 报、true 不报、undefined（未加载）不报', () => {
    const i = base()
    i.mfaEnabled = false
    const todos = deriveTodos(i)
    expect(todos).toHaveLength(1)
    expect(todos[0].id).toBe('mfa-off')
    expect(todos[0].to).toBe('/firewall/baseline')
    i.mfaEnabled = true
    expect(deriveTodos(i)).toHaveLength(0)
    i.mfaEnabled = undefined
    expect(deriveTodos(i)).toHaveLength(0)
  })
})

describe('deriveTodos · 排序与空态', () => {
  it('全部健康时返回空数组（供视图显示正向状态）', () => {
    expect(deriveTodos(base())).toEqual([])
  })

  it('所有 danger 排在 warn 之前，与数据源顺序无关', () => {
    const i = base()
    i.certs = [{ id: 1, domain: 'x', days_left: 20 }]           // warn 证书
    i.failedServices = 1                                         // danger 服务
    i.mfaEnabled = false                                         // warn MFA
    i.backups = [{ id: 2, kind: 'panel', last_result: 'fail', last_run_at: NOW, enabled: true }] // danger 备份
    const todos = deriveTodos(i)
    expect(todos.map(t => t.level)).toEqual(['danger', 'danger', 'warn', 'warn'])
    expect(todos.map(t => t.id)).toEqual(['backup-2', 'svc-failed', 'cert-1', 'mfa-off'])
  })
})

// ── 源码级接线守卫 ──
// 推导逻辑再正确，DashboardView 不接线就是又一个「假区块」（原 alerts 的教训）。
// 判据指向被检查的那一份（剔除注释行），且「恰好一次」而非 contains。
describe('DashboardView「需要关注」接线守卫', () => {
  const raw = readFileSync(new URL('../views/DashboardView.vue', import.meta.url), 'utf8')
  const prod = raw.split('\n').map(l => l.trim())
    .filter(l => l && !l.startsWith('//') && !l.startsWith('*') && !l.startsWith('<!--'))
    .join('\n')

  it('deriveTodos 被 import 且只接线一次', () => {
    expect(prod).toContain("import { deriveTodos")
    expect(prod.split('deriveTodos({').length - 1).toBe(1)
  })

  it('五路数据源都进 computed（含证书/备份/服务/站点/MFA），没有留占位空数组', () => {
    for (const key of ['certsReady:', 'backupsReady:', 'servicesReady:', 'sitesReady:', 'mfaEnabled:']) {
      expect(prod, `${key} 未接线`).toContain(key)
    }
    expect(prod, '站点源仍是占位空数组').not.toContain('sites: [],')
  })

  it('模板渲染 todos 且每条一键跳转 + 级别徽标；全健康有正向态', () => {
    expect(prod).toContain('v-for="t in todos"')
    expect(prod).toContain(':to="t.to"')
    expect(prod).toContain('t.level')
    expect(prod).toContain('v-else class="todo-ok"')
  })

  it('证书单独加载且并入 30s 轮询，不是只在挂载拉一次', () => {
    expect(prod.split('async function loadCerts()').length - 1).toBe(1)
    expect(prod).toContain('await loadCerts()')
    expect(prod).toContain('fn: loadStatusAndTodos')
  })
})
