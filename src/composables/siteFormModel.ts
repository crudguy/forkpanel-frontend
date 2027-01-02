/**
 * 站点表单模型：只依赖表单本身、不依赖 DOM / 列表 / 路由 / 请求的纯逻辑。
 *
 * 从 useSiteForm 抽出来的边界是「**只依赖表单本身**」的那一半：
 * - 表单默认值、多路由行的形状、路由行 → API 口径的转换；
 * - 应用模板常量（仅反向代理的预填提示）；
 * - 字段级校验常量（正则 / 后端字段映射 / 文案兜底）；
 * - 提交给 apply 的载荷（`applyBody`）与「哪些字段影响配置」的指纹（`confSpecNow`）。
 *
 * 之所以单独成 .ts：这些语义**必须可单测**（vitest 只收 .ts），与后端对齐的每一条
 * 约定都要有可执行断言。响应式壳（表单状态 / 模板预填 / 路由行增删）留在 useSiteForm。
 *
 * ⚠ 与后端严格对齐的四条语义，改字段名 / 默认值前先看 `panel-api/routes/sites.rs`：
 *   ① `waf` **缺省 = 保留库中现值**（不是关闭）；② `rate_per_sec: 0` = 不限速；
 *   ③ `burst` 只在限速且有值时下发（不限速却带 burst 会被后端 400——"配了但没生效"
 *      属静默失败，后端刻意拒绝）；④ `routes` 省略 ≠ 清空。
 *   同理 `upstreams` / `fpm` 虽已落库，但「编辑时回填真实值」才能避免再次下发时
 *   被静默清空——这条由 `formFromSite` 负责。
 */
import type { Site, SiteRoute, UriRateRule } from '@/api/types'
// IP 名单提交口径与 WafView 共用同一出处：两页提交的是同一个后端 ip_allow/ip_deny
import { normIp, normalizeMethods, normalizeUriRules } from './siteWaf'

// ── 应用模板（仅反向代理） ──
//
// Node / Java / Python / .NET 在 nginx 这一层**接入方式完全相同**——都是
// `proxy_pass` 到本机端口，渲染出的配置逐字节一致（见 panel-os 的 render_nginx）。
// 它们的差异只在「装什么运行时、用什么命令把进程拉起来」，所以做成**预填模板**，
// 而不是新的 `SiteKind` 变体：加 4 个类型 = 4 份产出同一份配置的 match 分支。
// 真正够格独立成类型的只有**协议不同**者（PHP 走 fastcgi_pass、将来的 gRPC 走 grpc_pass）。
export interface AppTemplate {
  key: string
  label: string
  /** 应用默认监听端口（仅作预填，用户可改） */
  port: number
  /** 面板包白名单里的运行时包名，用于「已装/未装」检测；null = 面板不托管该运行时 */
  runtimePkg: string | null
  /** 启动命令示例。**纯提示文案**，不进 nginx 配置——进程本身由 systemd / Docker 托管 */
  startCmd: string
  /** 典型框架，帮用户确认自己没选错 */
  typical: string
}

export const APP_TEMPLATES: AppTemplate[] = [
  { key: 'node', label: 'Node.js', port: 3000, runtimePkg: 'nodejs',
    startCmd: 'node server.js', typical: 'Express / NestJS / Next.js' },
  { key: 'java', label: 'Java', port: 8080, runtimePkg: 'default-jdk',
    startCmd: 'java -jar app.jar', typical: 'Spring Boot（内置 Tomcat）' },
  { key: 'python', label: 'Python', port: 8000, runtimePkg: null,
    startCmd: 'gunicorn app:app -b 127.0.0.1:8000', typical: 'Django / Flask / FastAPI' },
  { key: 'dotnet', label: '.NET', port: 5000, runtimePkg: null,
    startCmd: 'dotnet App.dll --urls http://127.0.0.1:5000', typical: 'ASP.NET Core（Kestrel）' },
]

/** 表单里的一条路由（`upstreams` 存成逗号分隔的字符串，便于 v-model 绑定）。 */
export interface RouteRow {
  prefix: string
  kind: 'proxy' | 'static' | 'php'
  upstreams: string
  spa: boolean
  fpm: string
  frontController: string
  /** kind=static：该路由自己的根目录（可选，覆盖站点级 root）；留空继承站点根 */
  root: string
}

export function newRoute(prefix: string, kind: RouteRow['kind']): RouteRow {
  return { prefix, kind, upstreams: '', spa: false, fpm: '', frontController: '', root: '' }
}

/** `RouteRow` → API 口径（只填该 kind 需要的字段，其余留空由后端忽略）。 */
export function rowToRoute(r: RouteRow): SiteRoute {
  if (r.kind === 'proxy') {
    return { prefix: r.prefix.trim(), kind: 'proxy', upstreams: r.upstreams.split(/[,\s]+/).filter(Boolean) }
  }
  if (r.kind === 'php') {
    return { prefix: r.prefix.trim(), kind: 'php', fpm: r.fpm.trim(), front_controller: r.frontController.trim() }
  }
  return { prefix: r.prefix.trim(), kind: 'static', spa: !!r.spa, root: r.root.trim() || undefined }
}

// ── 错误定位常量：把后端报错落到**出问题的那个输入框旁边** ──

/** 与后端 is_valid_domain 的语法段同口径（TLD 真实性只由后端校验，前端不内嵌列表）。 */
export const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
/** 与后端 is_valid_site_name 同口径：字母数字开头，后可接字母数字与 . _ -，长度 1~63。 */
export const SITE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/

/**
 * 后端 400 的字段名 → 表单字段 key + 中文兜底文案（见 panel-api `ApiError::bad_request`）。
 * 后端 reason 已是中文时优先用它（更具体），否则回退到这里的兜底（避免把英文甩给用户）。
 */
export const BACKEND_FIELD: Record<string, { key: string; msg: string }> = {
  name: { key: 'name', msg: '站点名称格式不正确' },
  domains: { key: 'domains', msg: '域名格式不正确' },
  root: { key: 'root', msg: '根目录不合法' },
  upstreams: { key: 'upstreams', msg: '后端地址不合法' },
  fpm: { key: 'fpm', msg: 'php-fpm 目标不合法' },
  redirect_target: { key: 'redirectTarget', msg: '重定向目标 URL 不合法' },
  redirect_code: { key: 'redirectCode', msg: '重定向状态码不合法' },
  'waf.profile': { key: 'wafProfile', msg: 'WAF 档位不合法' },
  'waf.rate_per_sec': { key: 'wafRate', msg: '限速取值不合法' },
  'waf.burst': { key: 'wafBurst', msg: '突发桶取值不合法' },
  'waf.conn_max': { key: 'wafConnMax', msg: '并发连接数取值不合法' },
  custom_conf: { key: 'customConf', msg: '自定义片段不合法' },
}

/** 后端 reason 是否已是给人看的中文——是则原样透出（更具体），否则用前端中文兜底。 */
export function fieldMsg(fallback: string, reason: string) {
  return /[\u4e00-\u9fff]/.test(reason) ? reason : fallback
}

/** 「用已有证书」的来源：粘贴 PEM / 服务器路径 / 从证书列表选（三选一互斥）。 */
export type CertSource = 'paste' | 'path' | 'list'

/** `existingCertFields` 的入参子集：SiteForm 与证书弹窗的独立状态都能直接传。 */
export interface ExistingCertInput {
  certSource: CertSource
  certId: number
  fullchain: string
  key: string
  certPem: string
  keyPem: string
}

/** 空表单。`wafRate: 0` / `wafBurst: 0` 与后端的"不限速 / 自动"语义一一对应。 */
export function emptyForm() {
  return {
    name: '', domains: '', root: '', enabled: true,
    kind: 'static', upstreams: '', fpm: '',
    spa: false, redirectTarget: '', redirectCode: 301,
    // 多路由表。**新建时给一条 `/` 静态兜底**——不是默认值，是必要条件：
    // 缺兜底的路由表会被后端拒（漏掉的路径会落到别的站点去，用户无从预期）。
    routes: [newRoute('/', 'static')] as RouteRow[],
    wafOn: false, wafProfile: 'basic', wafRate: 0, wafBurst: 0, wafConnMax: 0,
    // 观察模式（P1-6a）：命中只记日志不拦截。默认关闭——默认值不替用户放宽防护。
    wafObserve: false,
    // WAF 细项（051）：路径限速 / 空闲超时 / 方法白名单，随表单往返以免保存时被清空
    wafConnIdle: 0 as number, wafUriRules: [] as UriRateRule[], wafMethods: [] as string[],
    // 自定义配置片段（019）：插在主 server 块尾部（所有 location 之后），随保存并应用
    // 重新渲染下发；仅 owner 可改（后端 403 + 64KiB 双护栏）。空串 = 不使用。
    customConf: '',
    // 高级配置（020）：www 跳转 / TLS 强化 / 伪静态。默认值与后端 020 迁移一致
    wwwRedirect: 'off', tlsProfile: 'modern', tlsMin: 'TLSv1.2',
    hsts: false, hstsMaxAge: 300, hstsSub: false, hstsPreload: false,
    rewritePreset: 'none', rewriteCustom: '',
    // 访问控制 / 反代增强 / 站点日志（021）：默认值与后端 021 迁移一致
    ipAllow: '', ipDeny: '', authBasic: false, authUser: '', authPass: '',
    lbPolicy: 'least_conn', proxyConnectTimeout: 60, proxySendTimeout: 60, proxyReadTimeout: 60,
    logAccess: false, logError: false, logErrorLevel: 'error',
    // 新建态「保存后自动申请证书」（033）：'' = 暂不申请；http-01 = Let's Encrypt
    // 免费证书（需 certbot + 域名解析到位 + 80 可达）；self-signed = 面板自签；
    // existing = 用已有证书（三种来源互斥：certSource=paste 粘贴 PEM / path 服务器路径 /
    // list 从证书列表选）。仅新建流程消费：站点落库拿到 id 后立即提交 ssl/apply；
    // 编辑态的证书管理走 <SiteSslSection>，这些字段对编辑弹窗无意义（保存体也不携带）。
    autoSsl: '' as '' | 'http-01' | 'self-signed' | 'existing',
    certSource: 'paste' as CertSource,
    certId: 0,
    fullchain: '',
    key: '',
    certPem: '',
    keyPem: '',
    // 对象说明（备注，022）：便签式内联编辑，独立于大表单保存
    remark: '',
  }
}

export type SiteForm = ReturnType<typeof emptyForm>

/**
 * 已有站点 → 表单（编辑弹窗的预填）。
 *
 * 这段映射是「打开编辑弹窗」最容易静默出错的地方：漏回填一个已落库字段，保存
 * 时就会把它当空值重新下发，把库里的真实配置清掉（反代后端 / fpm / WAF 都踩过）。
 * 故与 `emptyForm` 放在一起，由单测逐字段钉住。
 *
 * 只做纯映射；模板反推（`detectTemplateFromUpstreams`）、运行时探测等副作用仍由
 * 调用方在赋值之后执行（它们依赖表单已经写进 `form.value`）。
 */
export function formFromSite(s: Site): SiteForm {
  return {
    ...emptyForm(),
    name: s.name, domains: s.domains.join(', '), root: s.root, enabled: s.enabled,
    // 类型**从站点真实值预填**。此前写死 'static'，于是「编辑反代站 → 应用」
    // 会把它静默改写成静态站（后端当时也没存真实类型，两侧一起错）。
    kind: ['proxy', 'php', 'redirect', 'routed'].includes(s.kind) ? s.kind : 'static',
    // 多路由回填：后端已校验并归一化过（末尾 / 已去重），可直接编辑。
    // 兜底缺失时补一条——正常不会发生（写入方已拦），但避免打开就是空表无从下手。
    routes: s.kind === 'routed' && (s.routes ?? []).length
      ? (s.routes ?? []).map((r): RouteRow => ({
          prefix: r.prefix,
          kind: r.kind,
          upstreams: (r.upstreams ?? []).join(', '),
          spa: !!r.spa,
          fpm: r.fpm ?? '',
          frontController: r.front_controller ?? '',
          root: r.root ?? '',
        }))
      : [newRoute('/', 'static')],
    // 后端已把 upstreams/fpm 落库（migration 009），编辑时回填真实值：
    // 否则编辑反代/PHP 站再应用，后端配置会被静默清空。
    upstreams: (s.upstreams ?? []).join(', '),
    fpm: s.fpm ?? '',
    // SPA 回退仅 static 类型有意义：编辑时回填真实值，其余类型恒 false。
    spa: s.kind === 'static' && s.spa,
    // 整站重定向：编辑时回填目标 URL 与状态码（kind=redirect 时才有意义）。
    redirectTarget: s.redirect_target ?? '',
    redirectCode: s.redirect_code ?? 301,
    wafOn: s.waf_enabled,
    wafProfile: s.waf_profile ?? 'basic',
    wafRate: s.waf_rate_per_sec ?? 0,
    wafBurst: s.waf_burst ?? 0,
    wafConnMax: s.waf_conn_max ?? 0,
    wafObserve: !!s.waf_observe,
    wafConnIdle: s.waf_conn_idle_timeout ?? 0,
    wafUriRules: normalizeUriRules(s.waf_uri_rate_rules),
    wafMethods: normalizeMethods(s.waf_method_allow),
    // 自定义片段回填（019）：null / 缺失一律落空串，textarea 里就是干净的空白。
    customConf: s.custom_conf ?? '',
    // 高级配置回填（020）：库里都有 DEFAULT，缺失时回落到与后端相同的默认值
    wwwRedirect: s.www_redirect || 'off',
    tlsProfile: s.tls_profile || 'modern',
    tlsMin: s.tls_min || 'TLSv1.2',
    hsts: !!s.hsts,
    hstsMaxAge: s.hsts_max_age ?? 300,
    hstsSub: !!s.hsts_include_sub,
    hstsPreload: !!s.hsts_preload,
    rewritePreset: s.rewrite_preset || 'none',
    rewriteCustom: s.rewrite_custom ?? '',
    // 访问控制 / 反代增强 / 站点日志（021）回填：库里都有 DEFAULT，缺失时回落到与后端相同的默认值
    ipAllow: (s.ip_allow ?? []).join(', '),
    ipDeny: (s.ip_deny ?? []).join(', '),
    authBasic: !!s.auth_basic,
    authUser: s.auth_user ?? '',
    authPass: '', // 口令只写不读，永不回填
    lbPolicy: s.lb_policy || 'least_conn',
    proxyConnectTimeout: s.proxy_connect_timeout ?? 60,
    proxySendTimeout: s.proxy_send_timeout ?? 60,
    proxyReadTimeout: s.proxy_read_timeout ?? 60,
    logAccess: !!s.log_access,
    logError: !!s.log_error,
    logErrorLevel: s.log_error_level || 'error',
    // 对象说明回填（022）
    remark: s.remark ?? '',
  }
}

/** 组装 apply 的 waf 段。 */
export function wafPayload(f: SiteForm) {
  if (!f.wafOn) return { enabled: false }
  const p: Record<string, unknown> = {
    enabled: true,
    profile: f.wafProfile,
    rate_per_sec: f.wafRate,   // 0 = 不限速（后端语义）
  }
  // burst 只在限速且有值时下发：不限速却带 burst 会被后端 400（"配了但没生效"
  // 属于静默失败，后端刻意拒绝）；缺省时让后端按 rate×2 计算。
  if (f.wafRate > 0 && f.wafBurst > 0) p.burst = f.wafBurst
  // 并发连接数与限速正交：0 = 不限，但照样下发让后端能覆盖旧值
  p.conn_max = f.wafConnMax
  // 观察模式必须**显式下发**：后端"省略 = 保留现值"，不下发等于用户关不掉它。
  p.observe = f.wafObserve
  // 细项（051）同样恒下发：空数组 / 0 也发，否则清不掉旧配置（PATCH 省略 = 保留）。
  p.conn_idle_timeout = f.wafConnIdle || 0
  p.uri_rate_rules = normalizeUriRules(f.wafUriRules)
  p.method_allow = normalizeMethods(f.wafMethods)
  return p
}

/** 站点类型 → apply 载荷里的目标值（proxy / php / redirect 的目标会直接进 nginx 配置文本）。 */
export function kindTargets(f: SiteForm) {
  const kind = f.kind
  if (kind === 'proxy') return { upstreams: f.upstreams.split(/[,\s]+/).filter(Boolean) }
  if (kind === 'php') return { fpm: f.fpm.trim() }
  if (kind === 'redirect') return { redirect_target: f.redirectTarget.trim(), redirect_code: f.redirectCode }
  // 多路由：整表下发。省略 ≠ 清空（后端 `routes` 缺省 = 保留库中现有表）。
  if (kind === 'routed') return { routes: f.routes.map(rowToRoute) }
  return {}
}

/**
 * 组装 `POST /sites/apply` 的载荷（「渲染并下发站点配置」这一步）。
 *
 * 与列表行「重载」的区别：重载只让 nginx 重读**磁盘上已有的**配置、不重新渲染；
 * 改了域名 / 类型 / WAF 后必须走这里才会生效。
 *
 * @param includeCustomConf 仅 owner 传 true——后端语义是「缺省 = 保留库中现值」，
 *                          非 owner 传 values 反而在服务端不生效，不传才不会误清。
 */
export function applyBody(
  f: SiteForm,
  o: { name: string; domains: string[]; regenerate?: boolean; includeCustomConf: boolean },
) {
  return {
    name: o.name,
    domains: o.domains,
    root: f.root.trim() || o.name,
    force_https: true,
    kind: f.kind,
    // SPA 回退仅对 static 类型有意义：其余类型强制 false，避免误带入反代/重定向。
    spa: f.kind === 'static' ? !!f.spa : false,
    ...kindTargets(f),
    // 仅「手动维护 + 用户选了重新生成」才带：后端据此按本次表单覆盖手写配置
    ...(o.regenerate ? { regen_conf: true } : {}),
    // 自定义片段（019，仅 owner）：空串 = 清空、非空 = 覆盖；非 owner **不传**
    ...(o.includeCustomConf ? { custom_conf: f.customConf } : {}),
    // 高级配置（020）：显式传即覆盖（校验在后端走白名单/区间）
    www_redirect: f.wwwRedirect,
    tls_profile: f.tlsProfile,
    tls_min: f.tlsMin,
    hsts: f.hsts,
    hsts_max_age: f.hstsMaxAge,
    hsts_sub: f.hstsSub,
    hsts_preload: f.hstsPreload,
    rewrite_preset: f.rewritePreset,
    rewrite_custom: f.rewriteCustom,
    // 访问控制 / 反代增强 / 站点日志（021）：IP 名单以逗号分隔字符串提交（后端解析/校验）
    ip_allow: normIp(f.ipAllow),
    ip_deny: normIp(f.ipDeny),
    auth_basic: f.authBasic,
    auth_user: f.authUser.trim() || null,
    // 口令只写不读：仅在本次填写了才提交（否则保留现有 htpasswd 文件，不误清）
    ...(f.authPass ? { auth_pass: f.authPass } : {}),
    lb_policy: f.lbPolicy,
    proxy_connect_timeout: f.proxyConnectTimeout,
    proxy_send_timeout: f.proxySendTimeout,
    proxy_read_timeout: f.proxyReadTimeout,
    log_access: f.logAccess,
    log_error: f.logError,
    log_error_level: f.logErrorLevel,
    waf: wafPayload(f),
  }
}

/**
 * 表单规格的本地指纹：供视图判断「本次编辑是否改了影响配置的字段」
 * （决定手动维护站点保存前是否弹二选一）。
 *
 * ⚠ 字段清单与后端 `deploy_fingerprint`（panel-api/routes/sites.rs）保持一致——
 *   两边新增「影响 render 输出」的字段时必须同步加，否则该字段改动不触发保存时
 *   弹窗（兜底：后端 conf_stale 仍会把它标成「未同步」，属事后提醒而非漏报）。
 */
export function confSpecNow(f: SiteForm): string {
  return JSON.stringify([
    f.name.trim(),
    f.domains.trim(),
    f.root.trim(),
    f.kind,
    !!f.spa,
    f.upstreams.split(/[,\s]+/).filter(Boolean),
    f.fpm.trim(),
    f.redirectTarget.trim(),
    f.redirectCode,
    f.wafOn,
    f.wafProfile,
    f.wafRate,
    f.wafBurst,
    f.wafConnMax,
    f.wafObserve,
    f.wafConnIdle, // 051：WAF 细项同样改变 render 输出
    normalizeUriRules(f.wafUriRules), normalizeMethods(f.wafMethods),
    f.routes.map(rowToRoute),
    // 019：片段也是渲染输出的一部分（插在 server 块尾）——不进指纹的话，手动站点
    // 只改片段后保存不会弹二选一、磁盘文件静默不动（后端 018 起指纹同款含它）。
    f.customConf,
    // 高级配置（020）：同样改变渲染输出，漏了就不会弹「未同步」二选一
    f.wwwRedirect,
    f.tlsProfile,
    f.tlsMin,
    f.hsts,
    f.hstsMaxAge,
    f.hstsSub,
    f.hstsPreload,
    f.rewritePreset,
    f.rewriteCustom,
    // 访问控制 / 反代增强 / 站点日志（021）：同样改变 render 输出。
    // 漏一个字段 ⇒ 手动维护站点只改它时保存不弹二选一、磁盘配置静默不动；
    // 字段集与后端 `advanced_json_of`（panel-api/routes/sites/model.rs）逐项对齐。
    normIp(f.ipAllow),
    normIp(f.ipDeny),
    f.authBasic,
    f.authUser.trim(),
    f.lbPolicy,
    f.proxyConnectTimeout,
    f.proxySendTimeout,
    f.proxyReadTimeout,
    f.logAccess,
    f.logError,
    f.logErrorLevel,
  ])
}
