/**
 * 文件页（FilesView）与目录选择器的**路径纯逻辑单一事实源**。
 *
 * 抽出来的原因不是"整洁"：这几个函数在 `.vue` 的 `<script setup>` 里时
 * vitest 收不到（vitest 只收 `src/**\/*.test.ts` 且无 vue 插件），等于**结构上不可测**。
 * 而它们恰恰是三处各写一份、边界各差一点的那一类：
 * - `DirectoryPickerDialog` 的 `norm/basename/parentOf/joinDir`
 * - `AppsView` 的 `dirnameOf`
 * - `FilesView` 的 `tabLabel / up / full / 面包屑`
 * 语义差异是真实的（详见各函数注释），收口时逐个核对过，**只收敛等价的那些**。
 *
 * 三条硬边界（三者都是"不知道就会静默出错"）：
 * 1. 根 `/` 不得参与拼接产生 `//x`——拼出来的路径照样能过一次网络请求，但
 *    作为 key 去比对时 `/home` 与 `//home` 是两个值（目录树的展开链会因此断掉）。
 * 2. 上级目录到顶一律停在 `/`，不返回空串。
 * 3. 输入可能带尾斜杠（`/a/`），一律先归一化再处理。
 */

/** 面包屑的一段：label 是显示文案，to 是点击直达的路径。 */
export interface Crumb {
  label: string
  to: string
}

/** 归一化：去掉尾斜杠；空串（含全是斜杠）视为根。 */
export function normalizePath(p: string): string {
  return p.replace(/\/+$/, '') || '/'
}

/** 路径的最后一段；根路径返回 `/`（调用方据此判断"已在根"）。 */
export function baseName(p: string): string {
  const n = normalizePath(p)
  if (n === '/') return '/'
  return n.slice(n.lastIndexOf('/') + 1) || '/'
}

/** 上级目录；到顶一律停在 `/`。 */
export function parentPath(p: string): string {
  const n = normalizePath(p)
  if (n === '/') return '/'
  const i = n.lastIndexOf('/')
  return i <= 0 ? '/' : n.slice(0, i)
}

/**
 * 目录 + 条目名 → 完整路径。
 *
 * ⚠ 根目录下的拼接是 `'' + '/' + name`，**不是** `'/' + '/' + name`：
 * `//bin` 能过网络请求，但按路径字符串做 key 的地方（目录树的 expandTo、
 * 选中集合的条目名比对）会把它与 `/bin` 当成两个东西。
 */
export function joinPath(base: string, name: string): string {
  const n = normalizePath(base)
  return (n === '/' ? '' : n) + '/' + name
}

/** 标签 / 标题用的目录名：根显示为「根目录」。 */
export function dirLabel(p: string): string {
  if (normalizePath(p) === '/') return '根目录'
  return baseName(p) || '根目录'
}

/**
 * 面包屑：逐段拼回绝对路径。
 *
 * 后端返回的 path 已是规范路径（resolve 后的 SafePath 显示值），所以逐段累加
 * 就是合法路径，**前端不解析 `..`**——拼路径在前端毫无意义，后端沙箱才是唯一防线。
 *
 * ⚠ 根路径（无分段）首段显示 `/` 而非「根目录」：标签页标题 `dirLabel('/')`
 * 已是「根目录」，两者在根目录时紧挨着会重复成「根目录 根目录」（真机截图）。
 * 深路径下仍保留「根目录」作可点锚点——若连同分隔符一起换成 `/`，会叠成 `//var`，
 * 反而更乱。所以只针对「当前就在根」这一个场景收口。
 */
export function buildCrumbs(path: string): Crumb[] {
  const segs = normalizePath(path).split('/').filter(Boolean)
  const out: Crumb[] = [{ label: segs.length ? '根目录' : '/', to: '/' }]
  let acc = ''
  for (const s of segs) {
    acc += '/' + s
    out.push({ label: s, to: acc })
  }
  return out
}

/**
 * 路径是否落在目录白名单内。
 *
 * roots 为空 = 不限制目录（owner 默认态，与后端 resolve_impl 的分支一致）⇒ 全部放行。
 * 比较按**组件边界**：`/home` 放行 `/home` 与 `/home/a`，但绝不放行 `/homework`
 * ——用裸 `startsWith(root)` 会把同前缀的兄弟目录误判为授权。
 */
export function isWithinRoots(p: string, roots: readonly string[]): boolean {
  if (roots.length === 0) return true
  const n = normalizePath(p)
  return roots.some((r) => {
    const root = normalizePath(r)
    return n === root || n.startsWith(root === '/' ? '/' : root + '/')
  })
}

/** 包含 p 的**最长**允许根；不在任何根内返回 `null`（roots 为空视为 `/`）。 */
export function enclosingRoot(p: string, roots: readonly string[]): string | null {
  if (roots.length === 0) return '/'
  const n = normalizePath(p)
  let best: string | null = null
  for (const r of roots) {
    const root = normalizePath(r)
    const inside = n === root || n.startsWith(root === '/' ? '/' : root + '/')
    if (inside && (best === null || root.length > best.length)) best = root
  }
  return best
}

/**
 * 白名单感知的面包屑：从「包含当前路径的允许根」开始，不生成更上层。
 *
 * 不能直接复用 buildCrumbs：它首项恒为 `to:'/'`，白名单只有 `/home` 时会出现
 * 一个可点的「根目录」——点进去 50001，而面包屑还停在旧路径上，用户切不回来
 * （用户的原话：「不要让用户点到根目录，否则没法切回去」）。
 *
 * 越界路径仍保留一个可点的「回到授权目录」锚点：`load()` 失败时 tab.path 会
 * 落到目标路径，此时若所有 crumb 都不可点，用户就真的被困在错误页里了。
 */
export function buildAllowedCrumbs(path: string, roots: readonly string[]): Crumb[] {
  if (roots.length === 0) return buildCrumbs(path)
  const n = normalizePath(path)
  const root = enclosingRoot(n, roots)
  if (root === null) {
    const safe = normalizePath(roots[0])
    return [
      { label: dirLabel(safe), to: safe },
      { label: baseName(n), to: n },
    ]
  }
  // 根作首段时，深路径仍显示「根目录」而不是 `/`——后者会和分隔符叠成 `//a`。
  // 只有「当前就在根」时才用 `/`，与 buildCrumbs 的标签页去重规则一致。
  const rootLabel = root === '/' ? (n === '/' ? '/' : '根目录') : dirLabel(root)
  const out: Crumb[] = [{ label: rootLabel, to: root }]
  const rel = root === '/' ? n.slice(1) : n.slice(root.length + 1)
  let acc = root
  for (const s of rel.split('/').filter(Boolean)) {
    acc = acc === '/' ? '/' + s : acc + '/' + s
    out.push({ label: s, to: acc })
  }
  return out
}

/**
 * 面包屑折叠：超过 `maxShown` 段时中段折成一个可点的「…」。
 *
 * 折叠段落在第 2 段（根目录之后第一级），而不是"折叠位置的前一段"——它是给
 * 用户的落脚点，必须是一段真实存在的、能一路点回来的路径。
 *
 * 只返回数组：原实现还带一个 `collapsedFrom`，但模板里**没有任何地方读它**
 * （折叠与否看元素个数即可）。留着就是"登记了没人读"的字段。
 */
export function collapseCrumbs(crumbs: Crumb[], maxShown = 6): Crumb[] {
  if (crumbs.length <= maxShown) return crumbs
  return [
    ...crumbs.slice(0, 2),
    { label: '…', to: crumbs[1].to },
    ...crumbs.slice(-3),
  ]
}

/**
 * 路径框输入 → 绝对路径。
 *
 * 绝对路径（以 `/` 开头）归一化后原样返回；相对路径拼到当前目录下——用户在
 * 文件管理器里输入「logs」这类短名时，预期是「当前目录下的 logs」而不是根目录。
 *
 * 刻意**不解析 `..`**：前端拼路径毫无意义，越界与穿越由后端沙箱拒绝；这里只负责
 * 把「用户写的那串」变成可交给 `isAllowedPath` 与 `load()` 的形态。
 * 空串返回当前目录（调用方应先判空，避免把「没改」当成「跳到根」）。
 */
export function resolveTypedPath(input: string, current: string): string {
  const v = input.trim()
  if (!v) return normalizePath(current)
  return v.startsWith('/') ? normalizePath(v) : joinPath(current, v)
}

/** 八进制权限位（如 644 / 0755）：3-4 位 0-7，允许两侧空白。 */
export function isOctalMode(v: string): boolean {
  return /^[0-7]{3,4}$/.test(v.trim())
}

/**
 * 文件页默认落点：授权白名单的第一个目录（空白名单 = 不限制 ⇒ `/`）。
 *
 * 语义对齐后端 `resolve_impl` 的多根循环——它也是按 allowed_roots 顺序逐个试，
 * 第一个能命中的就是用户实际能进的根。不能落 `/`：白名单只含 `/home` 时 `/`
 * 会被后端拒为 50001。只作**初始**落点，多根由工具行的授权目录选择器切换。
 */
export function defaultRootOf(roots: readonly string[]): string {
  return roots.length > 0 ? roots[0] : '/'
}
