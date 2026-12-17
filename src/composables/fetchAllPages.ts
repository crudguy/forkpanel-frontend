/**
 * 服务端分页表的「全部」档位：逐页拉取合并。
 *
 * 审计（单页上限 100）、WAF 拦截事件（500）、数据库数据浏览（200）的接口都把
 * page_size / limit 限死在很小的值，前端要提供「全部」只能循环翻页取。但总数可能极大
 * （审计 5 万行、数据表百万行）：无限拉取会拖慢接口，也会把浏览器 DOM 撑爆。
 * 故统一设硬顶 `ALL_PAGES_MAX_ROWS`：达到上限即停并回报 `truncated`，
 * 页面据此显示可见的截断提示——不允许静默截断后仍说「已显示全部」。
 */

/** 「全部」档位单次最多合并的行数（三个服务端分页表共用同一硬顶） */
export const ALL_PAGES_MAX_ROWS = 2000

export interface PageChunk<T> {
  items: T[]
  /** 后端随本页返回的总条数；接口不返回总数的（WAF 事件）留空 */
  total?: number
}

export interface FetchAllPagesOpts<T> {
  /** 单次请求条数（不得超过对应接口的单页上限） */
  chunk: number
  /** 取第 page 页（从 1 起） */
  fetchPage: (page: number) => Promise<PageChunk<T>>
  /** 最多合并行数，缺省 ALL_PAGES_MAX_ROWS */
  max?: number
}

export interface FetchAllPagesResult<T> {
  rows: T[]
  /** 后端给出的总条数；接口不返回总数时为 undefined */
  total?: number
  /** 是否因触顶而可能还有数据未加载（无总数接口按最后一批是否取满保守判断） */
  truncated: boolean
}

export async function fetchAllPages<T>(opts: FetchAllPagesOpts<T>): Promise<FetchAllPagesResult<T>> {
  const max = opts.max ?? ALL_PAGES_MAX_ROWS
  const rows: T[] = []
  let total: number | undefined
  let page = 1
  for (;;) {
    const { items, total: t } = await opts.fetchPage(page)
    // 只认第一批带回来的总数：后续页即便不带也不影响已确定的终止条件
    if (total === undefined && typeof t === 'number') total = t
    rows.push(...items)
    if (rows.length >= max) {
      const truncated = total !== undefined ? total > max : items.length >= opts.chunk
      return { rows: rows.slice(0, max), total, truncated }
    }
    if (total !== undefined && rows.length >= total) return { rows, total, truncated: false }
    // 取不满一批 = 末页；即便已知 total 也据此收尾，避免后端数据在翻页间变少时死循环
    if (items.length < opts.chunk) return { rows, total, truncated: false }
    page++
  }
}
