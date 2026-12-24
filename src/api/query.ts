/**
 * 端点查询串拼装（从 endpoints.ts 抽出的纯逻辑）。
 *
 * 为什么独立成文件：endpoints.ts 是**端点清单**，受 TS_MAX 约束，且被后端
 * `ci/check-api-method.py` 按单个文件解析（端点不能搬走）。这里只有与具体路径
 * 无关的 URLSearchParams 细节——0 是否保留、空串是否跳过、如何编码——抽出来
 * 才能单测，端点条目也能保持「一眼扫完」的形态。
 *
 * 语义：
 * - `undefined` / `null` / 空串不写入（与「可选筛选参数」的既有写法一致）；
 * - `0` 与 `false` **会**写入：limit=0 在任务列表里是合法值（不限），
 *   用 `if (v)` 判真会把它静默当成缺省。
 */
export type QueryValue = string | number | boolean | null | undefined

export function withQuery(path: string, params: Record<string, QueryValue>): string {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    p.set(k, String(v))
  }
  const s = p.toString()
  return s ? `${path}?${s}` : path
}
