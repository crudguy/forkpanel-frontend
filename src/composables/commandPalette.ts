/**
 * 命令面板的纯逻辑：从路由表生成候选 + 模糊过滤。
 *
 * 为什么从 `router.getRoutes()` 生成而不是手抄一份 NAV_ITEMS：
 * 手抄清单必然漂移——新增 Tab、改名、重定向都会让面板里出现点不到的假入口，
 * 而"命令面板里有但点不开"比"没有命令面板"更伤信任。路由表是唯一事实源。
 */
export interface RouteLike {
  name?: unknown
  path: string
  meta?: { title?: unknown } | unknown
  /** 重定向记录没有 name，会被 buildCommands 自然过滤；此处仅为类型兼容 */
  redirect?: unknown
}

export interface CommandItem {
  /** 列表 key：路由项用 path，动作项用 `action:<id>`（两者 path 会重复） */
  key: string
  name: string
  title: string
  path: string
  /** 有值 = 动作直达：跳到 path 并带 `?action=<id>`，由目标页打开它的表单弹窗 */
  action?: string
  keywords?: string
}

/**
 * 动作直达候选（J5）。
 *
 * 为什么不在这里直接调 API：建站/申请证书/建备份计划都需要表单与后端校验，
 * 在命令面板里重写一遍必然与目标页漂移（这正是本模块注释反对的"第二份清单"）。
 * 跳到目标页并带 `?action=` 让页面打开它已有的弹窗，门控也自然复用目标页判据
 * （见 CommandPalette.vue 的 `whyDisabledForPath(auth, it.path)`）。
 *
 * `path` 必须是真实存在的路由：buildCommands 会过滤掉目标页不在路由表里的动作，
 * 免得面板里出现点了跳不过去的假入口。`keywords` 只用于搜索，不参与门控。
 */
export interface PaletteAction {
  id: string
  title: string
  keywords: string
  path: string
}

export const PALETTE_ACTIONS: readonly PaletteAction[] = [
  { id: 'new-site', title: '新建站点', keywords: '建站 添加 网站', path: '/sites' },
  { id: 'issue-cert', title: '申请证书', keywords: 'ssl tls acme 证书', path: '/certs' },
  { id: 'new-plan', title: '新建备份计划', keywords: '备份 定时 计划', path: '/backups' },
]

/** 登录页/404/带参数的详情页不入面板：前者无布局壳，后两者无法直接跳转。 */
const EXCLUDED = new Set(['login', 'not-found', 'service-detail'])

export function buildCommands(
  routes: readonly RouteLike[],
  actions: readonly PaletteAction[] = PALETTE_ACTIONS,
): CommandItem[] {
  const seen = new Set<string>()
  const out: CommandItem[] = []
  for (const r of routes) {
    if (typeof r.name !== 'string' || EXCLUDED.has(r.name)) continue
    const meta = (r.meta ?? {}) as { title?: unknown }
    if (typeof meta.title !== 'string' || !meta.title) continue
    const path = r.path
    // 重定向记录没有 name（上面已排除）；动态段路径即使有 name 也不能跳
    if (!path.startsWith('/') || path.includes(':')) continue
    if (seen.has(path)) continue
    seen.add(path)
    out.push({ key: path, name: r.name, title: meta.title, path })
  }
  for (const a of actions) {
    // 目标页不在路由表里就不给这个动作：否则点到一条跳不过去的死链，
    // 比没有动作更伤信任（与上面过滤无 name / 动态段路由同一条纪律）。
    if (!seen.has(a.path)) continue
    out.push({
      key: `action:${a.id}`,
      name: a.id,
      title: a.title,
      path: a.path,
      action: a.id,
      keywords: a.keywords,
    })
  }
  return out
}

/**
 * 空格分词后全部命中才返回（AND）；标题前缀 > 标题包含 > 路径/路由名/动作关键词包含。
 * 标题与路径都搜，"audit" 和 "审计" 都能找到审计日志；动作另有 keywords，
 * 让"建站"能搜到"新建站点"（这些词不参与门控，只是别名）。
 */
export function filterCommands(items: readonly CommandItem[], query: string): CommandItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...items]
  const terms = q.split(/\s+/)
  return items
    .map((it) => {
      const title = it.title.toLowerCase()
      const path = it.path.toLowerCase()
      const name = it.name.toLowerCase()
      const keywords = (it.keywords ?? '').toLowerCase()
      let score = 0
      for (const t of terms) {
        if (title.startsWith(t)) score += 3
        else if (title.includes(t)) score += 2
        // 动作关键词（"建站"/"ssl"）只给 1 分，让标题命中排前面。
        else if (path.includes(t) || name.includes(t) || keywords.includes(t)) score += 1
        else return null
      }
      return { it, score }
    })
    .filter((x): x is { it: CommandItem; score: number } => x !== null)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.it)
}
