/**
 * 站点 WAF / IP 访问控制的纯装配逻辑（WafView.vue 用）。
 *
 * 为什么单独一个模块：这段逻辑原本写在 `WafView.vue` 的 `<script setup>` 里，而 SFC 内的
 * 函数 vitest 收不到（本项目无 vue 插件）。抽出来后，下面每条与后端约定的语义都有测试钉住，
 * 而不是只活在注释里。
 *
 * 与后端严格对齐的三条语义（改之前先看后端注释，别凭直觉）：
 *   · `waf` 缺省 = **保留库中现值**（不是关闭）→ 本页总是显式下发 `waf` 段
 *   · `rate_per_sec: 0` = 不限速；`burst` **仅在限速时才有意义** —— 不限速却带 burst
 *     会被后端 400（那属于"配了但没生效"的静默失败，后端刻意拒绝）
 *   · IP 名单提交口径：逗号分隔字符串；展示口径：逗号空格分隔
 */

import type { Site, UriRateRule, WafTemplate } from '@/api/types'

/** 方法白名单可选方法全集（050）：顺序与后端 `WAF_METHODS` 一致（规范化排序口径）。 */
export const WAF_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'] as const

/**
 * 方法白名单规范化：trim + 大写 + 过滤非法值 + 去重 + 按固定顺序排序。
 *
 * 与后端 `normalize_method_allow` 同一口径：只换输入顺序 / 大小写不算改动，
 * 否则「应用」按钮会为无意义差异亮起、基线比对误报冲突。过滤非法值同时
 * 保证前端不会把未知字符串发出去（后端仍会 400 兜底）。
 */
export function normalizeMethods(list: readonly string[] | null | undefined): string[] {
  const set = new Set<string>()
  for (const raw of list ?? []) {
    const up = raw.trim().toUpperCase()
    if ((WAF_METHODS as readonly string[]).includes(up)) set.add(up)
  }
  return WAF_METHODS.filter(m => set.has(m))
}

/** 每站点一份草稿：就地编辑，点「应用」才下发。 */
export interface Draft {
  on: boolean
  profile: string
  rate: number
  burst: number
  /** 每 IP 并发连接数上限；0 = 不限。与 rate 正交（不限速也能限连接数）。 */
  conn: number
  /**
   * 观察模式（P1-6a）：命中只记日志、不返回 403。
   *
   * ⚠ 必须进草稿并**恒下发**（`draftWafSeg` 里 `observe: d.observe`，不给兜底）。
   * 后端 `observe` 省略 = 保留现值；本页 apply 又带 IP 名单等**期望状态**覆盖。
   * 一旦这里写成"省略"，用户在别处切的观察模式虽不会被误关，但本页的勾选框
   * 就成了**只看不改的假控件**——改了没生效，比没有这个开关更糟。
   */
  observe: boolean
  /** 按 URI 路径的细粒度限速规则（048）：空数组 = 未配置。与整站 rate 正交。 */
  uriRules: UriRateRule[]
  /**
   * 空闲连接超时秒数（049）：0 = 不覆盖（沿用 nginx 默认 75s），1~300 = 站点级 keepalive_timeout。
   * 与 rate / conn 正交：回收已完成响应后长期空闲的 keep-alive 连接，防慢速长连接占 worker 配额。
   * 必须恒下发（0 也发），否则清空旧值会失效（后端 PATCH 语义"省略 = 保留"）。
   */
  connIdle: number
  /**
   * 方法白名单（050）：空数组 = 未配置（按档位默认：严格档 7 方法 / 基础档不限制）。
   * 非空 = 仅放行列表内方法，其余 405。基础档也可配（第一波⑦）。
   * 必须恒下发（空数组也发），否则清空旧值会失效（后端 PATCH 语义"省略 = 保留"）。
   */
  methodAllow: string[]
  ipAllow: string
  ipDeny: string
}

/**
 * URI 路径限速规则的规范化（排序 + 按 prefix 去重），供「保存草稿」「判脏」「基线」共用。
 *
 * 后端 `validate_uri_rate_rules` 会对规则按 prefix 排序并去重，故前端比较两张列表
 * 前也走同一规范化口径，否则「只换了行顺序」会被判成改动/冲突、逼用户白点应用。
 * 注入白名单校验只在后端做（同 SiteRoute 纪律：同约束放两处必漂移），前端输入框
 * 仅做 min/max 即时提示。
 */
export function normalizeUriRules(list: readonly UriRateRule[] | null | undefined): UriRateRule[] {
  const byPrefix = new Map<string, UriRateRule>()
  for (const r of list ?? []) {
    const prefix = r.prefix.trim()
    if (!prefix || byPrefix.has(prefix)) continue
    byPrefix.set(prefix, {
      prefix,
      rate_per_sec: Number(r.rate_per_sec) || 0,
      burst: Number(r.burst) || 0,
    })
  }
  return [...byPrefix.values()].sort((a, b) => a.prefix.localeCompare(b.prefix))
}

/**
 * 路径限速表单的即时校验（返回错误文案；空串 = 通过）。
 *
 * 只做「用户输入即时提示」：以 / 开头、数值范围、同前缀不重复。字符白名单与
 * 注入防护只在后端做（同 SiteRoute 纪律，同约束放两处必漂移）——后端返回 400
 * 后错误会落到页面错误条，不会静默下发非法配置。
 */
export function validateUriRulesInput(list: readonly UriRateRule[]): string {
  const seen = new Set<string>()
  for (const r of list) {
    const raw = r.prefix.trim()
    if (!raw.startsWith('/')) return `路径「${r.prefix}」必须以 / 开头`
    const prefix = raw.length > 1 ? raw.replace(/\/+$/, '') : '/'
    if (!Number.isInteger(r.rate_per_sec) || r.rate_per_sec < 1 || r.rate_per_sec > 1000) {
      return `路径「${prefix}」的限速需在 1 ~ 1000 之间`
    }
    if (!Number.isInteger(r.burst) || r.burst < 0 || r.burst > 10000) {
      return `路径「${prefix}」的突发桶需在 0 ~ 10000 之间`
    }
    if (seen.has(prefix)) return `路径「${prefix}」重复（同一前缀只能有一条规则）`
    seen.add(prefix)
  }
  return ''
}

/**
 * 空闲连接超时表单的即时校验（返回错误文案；空串 = 通过）。
 *
 * 0 = 不覆盖（沿用 nginx 默认 75s），1~300 = 站点级 keepalive_timeout；
 * 上限与后端 `WAF_CONN_IDLE_MAX` 一致。非整数（小数/NaN）后端会 400，这里先拦，
 * 避免把错误留到「应用」时才弹在页面错误条上。
 */
export function validateIdleTimeout(sec: number): string {
  if (!Number.isInteger(sec) || sec < 0 || sec > 300) {
    return '空闲连接超时需在 0 ~ 300 秒之间（0 = 不覆盖，沿用默认 75s）'
  }
  return ''
}

/**
 * IP 名单归一（提交口径）：逗号/空格分隔 → 逗号拼接。
 *
 * ⚠ 这是**跨页共用**的口径，别在各页另写一份：本页 `WafView.vue` 与站点表单
 * `useSiteForm.ts`（构造 ip_allow/ip_deny）必须用同一条，否则改了口径会一处改一处漏
 * ——两页提交的都是同一个后端字段，漂移的结果是有人的 IP 名单静默失效。
 */
export function normIp(v: string): string {
  return v.split(/[,\s]+/).filter(Boolean).join(',')
}

/** IP 名单展示（展示口径）：数组 → 逗号空格拼接，给用户看与编辑用的。 */
export function showIps(list: readonly string[]): string {
  return list.join(', ')
}

/** 站点现值 → 草稿。每次加载都重置，避免留下上次未应用的脏值。 */
export function toDraft(s: Site): Draft {
  return {
    on: s.waf_enabled,
    profile: s.waf_profile ?? 'basic',
    rate: s.waf_rate_per_sec ?? 0,
    burst: s.waf_burst ?? 0,
    conn: s.waf_conn_max ?? 0,
    observe: !!s.waf_observe,
    uriRules: normalizeUriRules(s.waf_uri_rate_rules),
    connIdle: s.waf_conn_idle_timeout ?? 0,
    methodAllow: normalizeMethods(s.waf_method_allow),
    ipAllow: showIps(s.ip_allow ?? []),
    ipDeny: showIps(s.ip_deny ?? []),
  }
}

/**
 * 草稿是否有未应用的改动。
 *
 * 两条易漏的语义，都靠测试钉住：
 *  1. IP 名单比较前先**归一**：用户把 "1.2.3.4, 5.6.7.8" 改成 "1.2.3.4 5.6.7.8"
 *     不算改动（提交口径相同），否则「应用」按钮会为一个无意义的差异而亮起。
 *  2. **关闭时不比较 profile/rate/burst**：WAF 关着的话这些值不会下发，拿它们判脏
 *     会让按钮永远亮着、点了却什么也没改（"改了但没生效"）。
 */
export function draftDirty(s: Site, d: Draft | undefined): boolean {
  if (!d) return false
  if (d.on !== s.waf_enabled) return true
  if (normIp(d.ipAllow) !== (s.ip_allow ?? []).join(',')) return true
  if (normIp(d.ipDeny) !== (s.ip_deny ?? []).join(',')) return true
  return d.on && (d.profile !== (s.waf_profile ?? 'basic')
    || d.rate !== (s.waf_rate_per_sec ?? 0)
    || d.burst !== (s.waf_burst ?? 0)
    || d.conn !== (s.waf_conn_max ?? 0)
    || d.connIdle !== (s.waf_conn_idle_timeout ?? 0)
    || d.observe !== !!s.waf_observe
    || JSON.stringify(normalizeUriRules(d.uriRules))
      !== JSON.stringify(normalizeUriRules(s.waf_uri_rate_rules))
    || JSON.stringify(normalizeMethods(d.methodAllow))
      !== JSON.stringify(normalizeMethods(s.waf_method_allow)))
}

/**
 * apply 体的公共字段——**逐站应用与模板套用共用**。
 *
 * ⚠️ 抽成函数而不是各写一份的实打实理由：apply 是「期望状态」**覆盖**，kind 专属
 * 字段漏传的代价分三种，都很贵：
 * - upstreams / fpm：后端按空值处理 → 反代 / PHP 站后端地址被**清空**（站点 502）；
 * - spa：后端缺省 false → 静态 SPA 站的回退被**静默关掉**（深层链接 404）；
 * - redirect_target / routes：后端**直接 400**（重定向 / 多路由站点必须整表下发），
 *   于是本页「应用」永远失败、WAF 设置不落库，勾选框看着取消了、库里其实没变。
 * 两条路径共用同一出处才不会漏配。
 * `root` 是后端必填 String（非 Option），恒有值；不兜底成站点名（那会静默改根目录）。
 */
export function siteBase(s: Site) {
  return {
    name: s.name,
    domains: s.domains,
    root: s.root,
    force_https: true,
    kind: s.kind,
    // SPA 回退只有 static 有意义；其余类型的后端本就强制 false（省略无害）。
    spa: s.kind === 'static' ? !!s.spa : undefined,
    upstreams: s.kind === 'proxy' ? (s.upstreams ?? []) : undefined,
    fpm: s.kind === 'php' ? (s.fpm ?? '') : undefined,
    redirect_target: s.kind === 'redirect' ? (s.redirect_target ?? undefined) : undefined,
    redirect_code: s.kind === 'redirect' ? (s.redirect_code ?? 301) : undefined,
    routes: s.kind === 'routed' ? s.routes : undefined,
  }
}

/**
 * 草稿 → `waf` 段。
 * 关闭时只发 `{ enabled: false }`（其余字段对关闭态无意义，且省得后端收到矛盾值）。
 * `burst` 仅在限速时下发：不限速却带 burst 会被后端 400。
 * `conn_max` 恒下发（正交于 rate）：0 也要发，否则清空旧值会失效。
 * `observe` 同样恒下发：后端"省略 = 保留"，不下发就等于本页的开关是假控件。
 * `uri_rate_rules` 同样恒下发（空数组也要发）：后端 PATCH 语义"省略 = 保留、
 * 显式空数组 = 清空"，不下发空数组就无法清空已有路径规则——又是一个假控件。
 * `conn_idle_timeout` 同理恒下发（0 也要发），否则无法清空已有空闲超时。
 */
export function draftWafSeg(d: Draft) {
  if (!d.on) return { enabled: false }
  return {
    enabled: true,
    profile: d.profile,
    rate_per_sec: d.rate,
    ...(d.rate > 0 && d.burst > 0 ? { burst: d.burst } : {}),
    conn_max: d.conn || 0,
    observe: d.observe,
    uri_rate_rules: normalizeUriRules(d.uriRules),
    conn_idle_timeout: d.connIdle || 0,
    method_allow: normalizeMethods(d.methodAllow),
  }
}

/**
 * 模板 → `waf` 段。套用即**强制开启**并把该站设成模板值。`rate` 空值当 0。
 *
 * 模板覆盖 WAF 页每行的全部配置项（051）：档位 / CC 限速 / 并发连接数 /
 * 路径限速 / 空闲超时 / 方法白名单。三组细项都**恒下发**（空数组 / 0 也发）：
 * 后端 PATCH 语义是「省略 = 保留现值」，不下发就等于模板里那一项对站点无效
 * ——清不掉的旧路径规则、旧方法白名单会继续生效。
 *
 * `observe` 恒 false：观察模式是**该站当下**的调试意图；跟着模板套用会把某次
 * 调试状态复制到之后所有站点，静默降低它们的防护。
 */
export function templateWafSeg(t: WafTemplate) {
  const rate = t.rate_per_sec || 0
  return {
    enabled: true,
    profile: t.waf_profile,
    rate_per_sec: rate,
    ...(rate > 0 && t.burst > 0 ? { burst: t.burst } : {}),
    conn_max: t.conn_max || 0,
    observe: false,
    uri_rate_rules: normalizeUriRules(t.uri_rate_rules),
    conn_idle_timeout: t.conn_idle_timeout || 0,
    method_allow: normalizeMethods(t.method_allow),
  }
}

/**
 * 模板 → 站点弹窗表单里的 WAF / IP 字段。
 *
 * 与 WAF 页「套用」共用 `templateWafSeg`（强制开启、observe 恒 false、不限速不带
 * burst），避免弹窗另写一份映射后与 WAF 页口径漂移。弹窗只预填，不直接下发。
 */
export function formWafFromTemplate(t: WafTemplate) {
  const seg = templateWafSeg(t)
  return {
    wafOn: true,
    wafProfile: seg.profile,
    wafRate: seg.rate_per_sec,
    wafBurst: seg.burst ?? 0,
    wafConnMax: seg.conn_max,
    wafObserve: seg.observe,
    wafConnIdle: seg.conn_idle_timeout,
    wafUriRules: seg.uri_rate_rules,
    wafMethods: seg.method_allow,
    ipAllow: showIps(t.ip_allow ?? []),
    ipDeny: showIps(t.ip_deny ?? []),
  }
}

/** 逐站「应用」体：站点自身草稿的 waf + ip。 */
export function applyBody(s: Site, d: Draft) {
  return {
    ...siteBase(s),
    waf: draftWafSeg(d),
    ip_allow: normIp(d.ipAllow),
    ip_deny: normIp(d.ipDeny),
  }
}

/** 模板「套用」体：模板的 waf + ip（模板已存为数组，直接逗号拼接，不再归一）。 */
export function applyTemplateBody(s: Site, t: WafTemplate) {
  return {
    ...siteBase(s),
    waf: templateWafSeg(t),
    ip_allow: (t.ip_allow ?? []).join(','),
    ip_deny: (t.ip_deny ?? []).join(','),
  }
}

/** 站点类型标签（未知一律按静态，不回退成空串让人以为取不到值）。 */
export function kindLabel(k: string): string {
  if (k === 'proxy') return '反代'
  if (k === 'php') return 'PHP'
  return '静态'
}

/**
 * 「应用前」的基线快照：只取 apply 体真正会写回的字段。
 *
 * 为什么不是整对象 JSON：`last_applied_at` / `conf_snapshot` / `enabled` 等会在每次
 * apply 后被后端改写，算进基线会让**紧接着的第二次应用永远被判冲突**。反过来，
 * name / domains / root / kind 专属字段（upstreams / fpm / spa / redirect_target /
 * routes）若在站点弹窗里被改过，本页持有的是旧 s，直接 apply 会把新值覆盖回去
 * —— 这些字段必须算进基线（口径与 `siteBase` 逐项对齐，漏一个就是静默覆盖）。
 * IP 名单排序后再比：只调顺序不改变语义，不该误报成冲突逼用户刷新。
 */
export function applyBaseline(s: Site): string {
  return JSON.stringify({
    name: s.name,
    domains: s.domains,
    root: s.root,
    kind: s.kind,
    spa: s.kind === 'static' ? !!s.spa : null,
    upstreams: s.kind === 'proxy' ? (s.upstreams ?? []) : null,
    fpm: s.kind === 'php' ? (s.fpm ?? '') : null,
    redirect_target: s.kind === 'redirect' ? (s.redirect_target ?? null) : null,
    redirect_code: s.kind === 'redirect' ? (s.redirect_code ?? 301) : null,
    routes: s.kind === 'routed' ? s.routes : null,
    waf_enabled: s.waf_enabled,
    waf_profile: s.waf_profile ?? null,
    waf_rate_per_sec: s.waf_rate_per_sec ?? null,
    waf_burst: s.waf_burst ?? null,
    waf_conn_max: s.waf_conn_max ?? null,
    waf_observe: !!s.waf_observe,
    waf_uri_rate_rules: normalizeUriRules(s.waf_uri_rate_rules),
    waf_conn_idle_timeout: s.waf_conn_idle_timeout ?? 0,
    waf_method_allow: normalizeMethods(s.waf_method_allow),
    ip_allow: [...(s.ip_allow ?? [])].sort(),
    ip_deny: [...(s.ip_deny ?? [])].sort(),
  })
}

/** 基线快照与重拉到的现值是否冲突；站点已被删除（latest 缺失）同样算冲突。 */
export function hasConflict(baseline: Site, latest: Site | undefined): boolean {
  if (!latest) return true
  return applyBaseline(baseline) !== applyBaseline(latest)
}
