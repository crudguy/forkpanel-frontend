/**
 * 概览页「需要关注」（待办驱动概览）的纯推导逻辑。
 *
 * ## 为什么抽出来
 * `.vue` 的 script setup 里没有可导入的纯逻辑单元（vitest 无 vue 插件，见仓库纪律），
 * 而待办的判据——什么算「快到期」「备份超期」「未开 WAF」——必须能被真跑断言覆盖，
 * 否则就是又一个「看起来有、实则恒空」的假区块（见 DashboardView 原 `alerts` 注释：
 * 它从后端从不返回的 `ov.alerts` 取值，永远显示「无活跃告警」）。
 *
 * ## 数据源纪律
 * 五条待办**全部消费前端已有的接口字段**，不新采指标、不动后端契约：
 * - 证书临近到期：Cert.days_left（`/certs`）
 * - 备份失败 / 超期：PlanDto.last_result / last_run_at（`/backups`）
 * - 服务异常：svc.failed（`/services`）
 * - 已部署站点未开 WAF：Site.deployed / waf_enabled（`/sites`）
 * - MFA 未启用：auth.me.mfa_enabled（`/auth/me`）
 *
 * ## 「数据齐了才判定」
 * 每一路都带 `ready` 标志：尚未抓完或抓取失败时**不产生条目**。理由与运行状态
 * 磁贴同构（P1-20）——「没抓到」不等于「没有问题」，把加载失败报成「证书正常」
 * 或把空列表报成「未开 WAF」都是撒谎。宁可这条暂时不出现，也不给假结论。
 *
 * ## 忽略 / 延后（043）
 * 待办会长期挂着，用户不打算处理的项需要能收起来。但**只做永久隐藏会掩盖恶化**：
 * 忽略「证书 30 天内到期」，40 天后真过期仍被隐藏，首页看起来全绿而站点已 502。
 * 因此每条记录都带 `fp`（内容指纹），当前指纹变了（等级升级 / 数量增加）即自动
 * 失效、提示重新出现。判定与清理都在 `splitTodos` 里（纯函数，可单测）。
 */

export type TodoLevel = 'danger' | 'warn'

/** 待办类别。与后端 `TodoKind`（routes/preferences.rs）一一对应。 */
export type TodoKind = 'cert' | 'backup' | 'service' | 'waf' | 'mfa'

export interface TodoItem {
  /** 稳定 key（v-for 用；同类多条时带 id；也是忽略记录的 key） */
  id: string
  kind: TodoKind
  level: TodoLevel
  message: string
  /** 一键跳转目标（站内路由） */
  to: string
  /**
   * 内容指纹：等级 + 数量档（如 `warn|3`）。
   * 忽略时记下它，当前指纹不同即视为「情况变了」→ 忽略失效、重新提示。
   * 刻意不含精确天数/时间戳：否则每天变一次，忽略就等于没做。
   */
  fingerprint: string
}

/** 一条忽略 / 延后记录（043，按登录用户存服务端）。 */
export interface TodoIgnore {
  /** 对应 TodoItem.id */
  key: string
  kind: TodoKind
  /** 0 = 不再提示；>0 = 该 Unix 秒之前不显示，到期自动恢复 */
  until: number
  /** 记录时的内容指纹 */
  fp: string
}

/** 证书临界阈值（天）：与 certLevel 的 warn/bad 分界一致——≤7 危险，≤30 警告。 */
export const CERT_DANGER_DAYS = 7
export const CERT_WARN_DAYS = 30
/** 备份「超期」阈值（小时）：每日计划超过 48h 没成功就值得看一眼。 */
export const BACKUP_STALE_HOURS = 48
const HOUR_SEC = 3600

export interface CertInput {
  id: number
  domain: string
  days_left: number | null
}

export interface BackupInput {
  id: number
  kind: string
  last_result: string | null
  last_run_at: number | null
  enabled: boolean
  /** 仅统计启用的计划；停用计划不报超期。默认 true 便于旧调用方。 */
}

export interface SiteWafInput {
  deployed: boolean
  waf_enabled: boolean
}

export interface TodosInput {
  /** 证书列表已抓取成功（失败/加载中时为 false） */
  certsReady: boolean
  certs: CertInput[]
  /** 备份列表已抓取成功 */
  backupsReady: boolean
  backups: BackupInput[]
  /** 服务列表已抓取成功 */
  servicesReady: boolean
  failedServices: number
  /** 站点列表已抓取成功 */
  sitesReady: boolean
  sites: SiteWafInput[]
  /** MFA 状态来自 /auth/me，me 未加载时为 undefined */
  mfaEnabled: boolean | undefined
  /** 当前时间（Unix 秒），注入以便真跑边界断言 */
  now: number
}

function certTodo(c: CertInput, now: number): TodoItem | null {
  // days_left 是后端按 now 算好的剩余天数；null = 到期时间未知（不猜测、不报警）
  if (c.days_left === null) return null
  // domains 是 JSON 数组、主域名解析失败时后端会给空串（历史脏数据）。
  // 兜底成 #id，否则文案会变成「证书  已过期」——空名字让用户无从下手。
  const name = c.domain || `#${c.id}`
  if (c.days_left <= CERT_DANGER_DAYS) {
    const d = c.days_left < 0 ? '已过期' : `仅剩 ${c.days_left} 天`
    return {
      id: `cert-${c.id}`, kind: 'cert', level: 'danger',
      message: `证书 ${name} ${d}`, to: '/certs', fingerprint: 'danger',
    }
  }
  if (c.days_left <= CERT_WARN_DAYS) {
    return {
      id: `cert-${c.id}`, kind: 'cert', level: 'warn',
      message: `证书 ${name} ${c.days_left} 天内到期`, to: '/certs', fingerprint: 'warn',
    }
  }
  return null
}

type BackupIssue = 'fail' | 'partial' | 'never' | 'stale'

/** 备份问题的聚合键。同类同状态合并成一条，避免 dev 环境多条同类计划列出重复文案。 */
function backupIssue(b: BackupInput, now: number): BackupIssue | null {
  if (!b.enabled) return null
  if (b.last_result === 'fail') return 'fail'
  if (b.last_result === 'partial') return 'partial'
  // last_run_at 为 null = 从未运行过；否则按阈值算超期。
  if (b.last_run_at === null) return 'never'
  return (now - b.last_run_at) > BACKUP_STALE_HOURS * HOUR_SEC ? 'stale' : null
}

const BACKUP_KIND_LABEL: Record<string, string> = { panel: '面板数据', site: '站点文件', db: '数据库' }
// 文案不含「备份」二字：前缀（「面板数据备份」/「2 个面板数据计划」）已带，
// 否则拼成「面板数据备份备份从未运行」。
const BACKUP_ISSUE_TEXT: Record<BackupIssue, string> = {
  fail: '失败，需检查',
  partial: '部分成功（远端失败），需检查',
  never: '从未运行',
  stale: `已超 ${BACKUP_STALE_HOURS} 小时未成功`,
}
const BACKUP_ISSUE_LEVEL: Record<BackupIssue, TodoLevel> = {
  fail: 'danger', partial: 'danger', never: 'warn', stale: 'warn',
}

function backupTodos(list: BackupInput[], now: number): TodoItem[] {
  // key = kind + issue；value = 命中数。同组 plans 的 id 取最小者作稳定 key。
  const grouped = new Map<string, { count: number; minId: number; kind: string; issue: BackupIssue }>()
  for (const b of list) {
    const issue = backupIssue(b, now)
    if (!issue) continue
    const key = `${b.kind}|${issue}`
    const g = grouped.get(key)
    if (g) { g.count++; g.minId = Math.min(g.minId, b.id) }
    else grouped.set(key, { count: 1, minId: b.id, kind: b.kind, issue })
  }
  const out: TodoItem[] = []
  for (const g of grouped.values()) {
    const label = BACKUP_KIND_LABEL[g.kind] ?? g.kind
    const prefix = g.count > 1 ? `${g.count} 个${label}计划` : `${label}备份`
    const level = BACKUP_ISSUE_LEVEL[g.issue]
    out.push({
      id: `backup-${g.minId}`,
      kind: 'backup',
      level,
      message: `${prefix}${BACKUP_ISSUE_TEXT[g.issue]}`,
      to: '/backups',
      // 数量进指纹：又多了一个计划出问题 → 忽略失效、重新提示
      fingerprint: `${level}|${g.count}`,
    })
  }
  return out
}

/**
 * 推导全部待办。顺序固定：danger 在前、warn 在后，各组内按证书→备份→服务→WAF→MFA。
 * 这样首屏永远先看到最该处理的，且顺序稳定不会因数据源返回次序抖动。
 */
export function deriveTodos(i: TodosInput): TodoItem[] {
  const out: TodoItem[] = []

  if (i.certsReady) {
    for (const c of i.certs) {
      const t = certTodo(c, i.now)
      if (t) out.push(t)
    }
  }
  if (i.backupsReady) out.push(...backupTodos(i.backups, i.now))
  if (i.servicesReady && i.failedServices > 0) {
    out.push({
      id: 'svc-failed',
      kind: 'service',
      level: 'danger',
      message: `${i.failedServices} 个服务异常，需重启或排查`,
      to: '/services/units?filter=failed',
      fingerprint: `danger|${i.failedServices}`,
    })
  }
  if (i.sitesReady) {
    const deployed = i.sites.filter(s => s.deployed)
    const exposed = deployed.filter(s => !s.waf_enabled).length
    // 只在「有已部署站点且至少一个没开 WAF」时提示；零站点 / 全开都不报，避免噪音。
    if (deployed.length > 0 && exposed > 0) {
      out.push({
        id: 'waf-off',
        kind: 'waf',
        level: 'warn',
        message: `${exposed} 个已部署站点未开启 WAF`,
        to: '/waf',
        // 新部署站点又没开 WAF → 数字变 → 忽略失效
        fingerprint: `warn|${exposed}`,
      })
    }
  }
  // mfaEnabled 为 undefined（/auth/me 未加载）时不判定——别把"不知道"报成"未启用"。
  if (i.mfaEnabled === false) {
    out.push({
      id: 'mfa-off', kind: 'mfa', level: 'warn',
      message: '当前账号未启用 MFA，登录仅有密码保护',
      to: '/firewall/baseline#mfa-card',
      // 内容恒定（没有"数量"可增加），忽略即真的不再提示
      fingerprint: 'warn',
    })
  }

  const rank: Record<TodoLevel, number> = { danger: 0, warn: 1 }
  return out.sort((a, b) => rank[a.level] - rank[b.level])
}

/** 由一条待办生成忽略记录。`until = 0` 表示不再提示。 */
export function makeIgnore(t: TodoItem, until: number): TodoIgnore {
  return { key: t.id, kind: t.kind, until, fp: t.fingerprint }
}

export interface SplitResult {
  /** 应展示的待办 */
  visible: TodoItem[]
  /** 已忽略、但在「已忽略 N 项」里仍可恢复的待办 */
  ignored: TodoItem[]
  /** 仍有效的忽略记录（应作为下一次回写的底稿；顺序与原数组一致） */
  kept: TodoIgnore[]
  /** 已失效的记录（到期 / 指纹变化 / 问题消失），调用方应回写清掉 */
  stale: TodoIgnore[]
}

/**
 * 把待办按忽略记录拆成「可见 / 已忽略」，同时判定哪些忽略记录已经失效。
 *
 * 失效条件（三条都会让提示重新出现）：
 * 1. 到期：`until > 0 && until <= now`；
 * 2. 内容变化：当前指纹 != 记录时的指纹（证书升级为 danger、未开 WAF 站点数增加…）；
 * 3. 问题消失：该类别数据**已就绪**，但对应 key 已不存在（证书被删、备份计划重建）。
 *
 * ⚠ 第 3 条必须带「该类别已就绪」这个前提。若某一路抓取失败导致 todos 里暂时没有
 * 该类别条目，而这里无条件清记录，那就是把「没抓到」当成「问题解决了」——用户
 * 刷新一次就把忽略记录丢光。未就绪时保留记录（`kept`），等真正抓到再判定。
 */
export function splitTodos(
  todos: TodoItem[],
  ignores: TodoIgnore[],
  readyKinds: ReadonlySet<TodoKind>,
  now: number,
): SplitResult {
  const byKey = new Map<string, TodoItem>()
  for (const t of todos) byKey.set(t.id, t)

  const active = new Set<string>()
  const kept: TodoIgnore[] = []
  const stale: TodoIgnore[] = []

  for (const ig of ignores) {
    if (ig.until !== 0 && ig.until <= now) { stale.push(ig); continue }
    const t = byKey.get(ig.key)
    if (!t) {
      if (readyKinds.has(ig.kind)) stale.push(ig)
      else kept.push(ig)
      continue
    }
    if (t.fingerprint !== ig.fp) { stale.push(ig); continue }
    active.add(ig.key)
    kept.push(ig)
  }

  return {
    visible: todos.filter(t => !active.has(t.id)),
    ignored: todos.filter(t => active.has(t.id)),
    kept,
    stale,
  }
}
