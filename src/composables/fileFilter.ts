/**
 * 文件列表的**本地过滤**语义（单一事实源）。
 *
 * ## 为什么是本地过滤而不是走后端
 * `list` 接口没有 search 参数，且它本身有 1000 项截断——给后端加搜索会引出
 * 「搜索是否也受截断」「匹配的是全库还是当前目录」一连串语义问题，而用户在
 * 文件管理器里要的只是「在这个已经看到的目录里快速找到某项」。本地过滤足够，
 * 且零接口变更。
 *
 * ## 三条硬语义（写进测试，别在这之外臆造）
 * 1. **只筛选、不排序**：目录优先的既有顺序由后端 `dirs_first` 决定，过滤只是
 *    在原顺序上挑子集。任何重排都会让「第几行」与用户预期脱节。
 * 2. **大小写不敏感的子串匹配**：文件名搜索的通行预期；不做前缀优先、不做模糊。
 *    查询串首尾空白会 trim——用户从别处粘贴时几乎总带空格。
 * 3. **空查询 / 纯空白 = 不过滤**：返回原数组本身（同一个引用），
 *    调用方可用 `filtered === entries` 判断「当前没有过滤」，无需再比长度。
 */

export interface FilterableEntry {
  name: string
  kind: string
  sensitive: boolean
}

/** 规范化查询串：trim + 小写。空串表示「不过滤」。 */
export function normalizeQuery(q: string): string {
  return q.trim().toLowerCase()
}

/**
 * 单个名称是否匹配查询串。
 *
 * 抽成独立函数是因为「匹配规则」有**第二个消费者**：上传完成后要判断新文件
 * 是否被当前筛选挡住（否则用户会以为上传失败）。若那里再写一遍 `includes`，
 * 一旦规则调整（比如将来支持分词），两处就会分叉，表现为「列表筛掉了它、
 * 提示却说它可见」。`filterEntries` 也复用本函数，确保只有一处规则。
 */
export function matchesQuery(name: string, query: string): boolean {
  const q = normalizeQuery(query)
  if (!q) return true
  return name.toLowerCase().includes(q)
}

/**
 * 按查询串过滤条目。
 *
 * @returns 查询为空时返回**入参数组本身**（引用相等），否则返回新数组。
 */
export function filterEntries<T extends FilterableEntry>(entries: T[], query: string): T[] {
  const q = normalizeQuery(query)
  if (!q) return entries
  return entries.filter((e) => matchesQuery(e.name, query))
}

/**
 * 过滤后的提示文案；无需提示时返回空串。
 *
 * 必须把「筛掉了多少」说出来：否则用户看到列表变短会以为文件被删了。
 * 0 条命中时文案不同——那通常是拼错了，提示「无匹配」比「筛掉 24 项」更有用。
 */
export function filterHint(total: number, shown: number, query: string): string {
  if (!normalizeQuery(query)) return ''
  if (shown === 0) return `没有匹配「${query.trim()}」的文件或文件夹`
  if (shown === total) return `共 ${total} 项，全部匹配`
  return `已按「${query.trim()}」筛选：显示 ${shown} / ${total} 项`
}

/** 隐藏条目 = 点开头的文件名（仅用于视觉弱化；是否列出由 showHidden 决定）。 */
export function isHiddenEntry(e: { name: string }): boolean {
  return e.name.startsWith('.')
}

export interface SortableEntry extends FilterableEntry {
  size: number
  modified: number | null
}
export type EntrySortKey = 'name' | 'size' | 'modified'
export type SortDir = 'asc' | 'desc'

/**
 * 文件列表排序（原 FilesView 内联 comparator，抽出来给单测与复用）。
 *
 * 目录恒在前是文件管理器的固定约定，方向只反转**组内**顺序——把目录也一起
 * 反转会让「点一下降序，文件夹全跑到底部」，与直觉相反。目录没有大小/时间
 * 可比（后端给 0），组内比较本就只在同类间发生。
 */
export function sortEntries<T extends SortableEntry>(
  entries: T[], key: EntrySortKey, dir: SortDir,
): T[] {
  const d = dir === 'asc' ? 1 : -1
  return entries.slice().sort((a, b) => {
    const dd = Number(b.kind === 'dir') - Number(a.kind === 'dir')
    if (dd) return dd
    if (key === 'name') return a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) * d
    if (key === 'size') return (a.size - b.size) * d
    return ((a.modified ?? 0) - (b.modified ?? 0)) * d
  })
}
