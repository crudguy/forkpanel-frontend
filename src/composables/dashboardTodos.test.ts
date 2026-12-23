import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  deriveTodos, splitTodos, makeIgnore,
  CERT_DANGER_DAYS, CERT_WARN_DAYS, BACKUP_STALE_HOURS,
  type TodosInput, type TodoItem, type TodoKind,
} from './dashboardTodos'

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
    expect(todos[0].to).toBe('/firewall/baseline#mfa-card')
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
    expect(prod).toContain('v-for="t in visibleTodos"')
    expect(prod).toContain(':to="t.to"')
    expect(prod).toContain('t.level')
    expect(prod).toContain('class="todo-ok"')
  })

  // 043 接线：忽略逻辑再正确，视图不接 `splitTodos` 就仍是「待办永远挂着」。
  // 判据分开钉：①拆分只接一次；②忽略记录真的读写服务端；③已忽略区可恢复；
  // ④危险级永久忽略走二次确认（不是点一下就消失）。
  it('忽略：splitTodos 接线一次，可见列表不再直接渲染 todos', () => {
    expect(prod.split('splitTodos(').length - 1).toBe(1)
    expect(prod).toContain('const visibleTodos = computed')
    expect(prod).not.toContain('v-for="t in todos"')
  })

  it('忽略记录读写 /user/preferences，字段名为 todo_ignores', () => {
    expect(prod.split('todo_ignores').length - 1).toBeGreaterThanOrEqual(3)
    expect(prod).toContain('API.preferences.self()')
    expect(prod).toContain('void loadIgnores()')
  })

  it('行尾用文字「忽略」，不再显示跳转箭头', () => {
    expect(prod).not.toContain('todo-go')
    expect(prod).toContain('>忽略</button>')
    expect(prod).toContain('@click="openIgnoreMenu(t, $event)"')
  })

  it('「N 项待处理」后提供「全部忽略」，批量含危险级时也先确认', () => {
    expect(prod).toContain('@click="ignoreAll"')
    expect(prod).toContain('function commitIgnoreAll()')
    expect(prod).toContain('confirmIgnoreAll')
    expect(prod).toContain('title="全部忽略当前提示"')
  })

  it('已忽略区常驻入口且逐条可恢复（忽略 ≠ 删除）', () => {
    expect(prod).toContain('ignoredTodos.length')
    expect(prod).toContain('@click="restoreTodo(t)"')
  })

  it('危险级永久忽略需二次确认；延后/永久两条路径都写记录', () => {
    expect(prod).toContain("t.level === 'danger'")
    expect(prod).toContain('confirmIgnore')
    expect(prod).toContain('makeIgnore(t, until)')
  })

  it('证书单独加载且并入 30s 轮询，不是只在挂载拉一次', () => {
    // 实现已抽到 useDashboardStatus：判据指向真正实现处，视图只检查接线。
    const statusSrc = readFileSync(new URL('./useDashboardStatus.ts', import.meta.url), 'utf8')
      .split('\n').map(l => l.trim())
      .filter(l => l && !l.startsWith('//') && !l.startsWith('*') && !l.startsWith('/*'))
      .join('\n')
    expect(statusSrc.split('async function loadCerts()').length - 1).toBe(1)
    expect(statusSrc).toContain('await loadCerts()')
    expect(prod).toContain('useDashboardStatus(')
    expect(prod).toContain('fn: () => loadStatusAndTodos()')
  })
})

// ── 043：忽略 / 延后 ──
// 判据全部指向 splitTodos 的行为，而不是"存了字段"：真正的风险是「忽略把恶化藏了」
// 或「加载失败一次就把忽略记录清光」，两者都必须在真跑里转红。

const ALL_READY: ReadonlySet<TodoKind> = new Set(['cert', 'backup', 'service', 'waf', 'mfa'] as TodoKind[])

function oneTodo(over: Partial<TodoItem> = {}): TodoItem {
  return {
    id: 'waf-off', kind: 'waf', level: 'warn',
    message: '2 个已部署站点未开启 WAF', to: '/waf', fingerprint: 'warn|2',
    ...over,
  }
}

describe('splitTodos · 可见与已忽略', () => {
  it('延后未到期 → 收进 ignored，不出现在 visible', () => {
    const t = oneTodo()
    const ig = makeIgnore(t, NOW + 3600)
    const r = splitTodos([t], [ig], ALL_READY, NOW)
    expect(r.visible).toEqual([])
    expect(r.ignored.map(x => x.id)).toEqual(['waf-off'])
    // 记录仍有效 → 应保留，别回写成空
    expect(r.kept).toEqual([ig])
    expect(r.stale).toEqual([])
  })

  it('「不再提示」（until=0）永久隐藏，不会因为时间流逝而恢复', () => {
    const t = oneTodo()
    const r = splitTodos([t], [makeIgnore(t, 0)], ALL_READY, NOW + 10 * 365 * 86400)
    expect(r.ignored).toHaveLength(1)
    expect(r.stale).toEqual([])
  })

  it('延后到期 → 重回列表，同时把过期记录标为 stale（调用方回写清掉）', () => {
    const t = oneTodo()
    const ig = makeIgnore(t, NOW)
    const r = splitTodos([t], [ig], ALL_READY, NOW)
    expect(r.visible.map(x => x.id)).toEqual(['waf-off'])
    expect(r.ignored).toEqual([])
    expect(r.stale).toEqual([ig])
    expect(r.kept).toEqual([])
  })

  it('内容恶化（指纹变化）→ 忽略失效、重新提示；这是"不能永久藏风险"的核心判据', () => {
    // 忽略时是「1 个站点未开」，现在是「3 个」→ 必须重新出现
    const t = oneTodo({ fingerprint: 'warn|3' })
    const ig = makeIgnore(oneTodo({ fingerprint: 'warn|1' }), 0)
    const r = splitTodos([t], [ig], ALL_READY, NOW)
    expect(r.visible.map(x => x.id)).toEqual(['waf-off'])
    expect(r.stale).toEqual([ig])
  })

  it('证书从「30 天内到期」升级为「仅剩 3 天」→ 永久忽略也挡不住', () => {
    const warn = deriveTodos({ ...base(), certs: [{ id: 7, domain: 'a.com', days_left: 20 }] })[0]
    const danger = deriveTodos({ ...base(), certs: [{ id: 7, domain: 'a.com', days_left: 3 }] })[0]
    expect(warn.fingerprint).not.toBe(danger.fingerprint)
    const r = splitTodos([danger], [makeIgnore(warn, 0)], ALL_READY, NOW)
    expect(r.visible.map(x => x.id)).toEqual(['cert-7'])
    expect(r.ignored).toEqual([])
  })

  it('同等级内数量变化也会穿透：服务从 1 个异常变 2 个', () => {
    const t1 = deriveTodos({ ...base(), failedServices: 1 })[0]
    const t2 = deriveTodos({ ...base(), failedServices: 2 })[0]
    expect(t1.fingerprint).not.toBe(t2.fingerprint)
    const r = splitTodos([t2], [makeIgnore(t1, 0)], ALL_READY, NOW)
    expect(r.visible).toHaveLength(1)
  })
})

describe('splitTodos · 失效记录清理', () => {
  it('问题消失且该类别已就绪 → 记录清理', () => {
    const ig = { key: 'waf-off', kind: 'waf' as const, until: 0, fp: 'warn|2' }
    const r = splitTodos([], [ig], ALL_READY, NOW)
    expect(r.stale).toEqual([ig])
    expect(r.kept).toEqual([])
  })

  it('该类别数据**未就绪**时保留记录：不能把「没抓到」当成「问题解决了」', () => {
    const ig = { key: 'waf-off', kind: 'waf' as const, until: 0, fp: 'warn|2' }
    const r = splitTodos([], [ig], new Set<TodoKind>(['cert']), NOW)
    expect(r.stale).toEqual([])
    expect(r.kept).toEqual([ig])
  })

  it('一条记录只影响自己：其余待办照常展示', () => {
    const waf = oneTodo()
    const mfa = oneTodo({ id: 'mfa-off', kind: 'mfa', message: 'MFA 未启用', to: '/firewall/baseline', fingerprint: 'warn' })
    const r = splitTodos([waf, mfa], [makeIgnore(waf, 0)], ALL_READY, NOW)
    expect(r.visible.map(x => x.id)).toEqual(['mfa-off'])
    expect(r.ignored.map(x => x.id)).toEqual(['waf-off'])
  })

  it('坏记录不吞掉待办：key 对不上任何现存条目且类别未就绪时，绝不误隐藏', () => {
    const t = oneTodo()
    const stale = { key: 'cert-999', kind: 'cert' as const, until: 0, fp: 'warn' }
    const r = splitTodos([t], [stale], new Set<TodoKind>(['waf']), NOW)
    expect(r.visible.map(x => x.id)).toEqual(['waf-off'])
    expect(r.ignored).toEqual([])
  })
})

