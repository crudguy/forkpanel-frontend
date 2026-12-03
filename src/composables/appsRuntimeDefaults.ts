/**
 * 应用表单「启动命令」的预填判据——纯函数，可在 node 环境单测。
 *
 * 默认命令的唯一事实源是后端 `/apps/catalog` 下发的 `default_exec`
 * （后端 `AppRuntime::default_exec()`）：前端**不另写一份运行时表**，
 * 否则新增运行时会静默缺默认值。这里只负责「什么时候该用它、什么时候
 * 必须让位给用户已经填的内容」。
 */
import type { AppRuntimeInfo } from '@/api/types'

/** 运行时 key → 默认启动命令；未选 / 未下发 / 空默认值一律返回空串，不抛错、不编造。 */
export function defaultExecFor(
  runtimes: readonly AppRuntimeInfo[],
  key: string | null | undefined,
): string {
  if (!key) return ''
  const d = runtimes.find(r => r.key === key)?.default_exec
  return typeof d === 'string' ? d.trim() : ''
}

/**
 * 弹窗打开（或目录刚加载完）时该显示什么：
 * - 已保存 / 已手填的内容非空 → 原样保留，默认值绝不覆盖；
 * - 空值 → 按当前运行时填默认；
 * - 未知运行时、默认命令本身为空（如 custom）→ 留空交给字段校验与后端 400。
 */
export function initialExecStart(
  saved: string | null | undefined,
  runtimes: readonly AppRuntimeInfo[],
  key: string | null | undefined,
): string {
  const own = (saved ?? '').trim()
  return own || defaultExecFor(runtimes, key)
}

/** 当前命令是否仍是某个自动预填值（用户改过就不再等，切换运行时不能吞掉）。 */
export function isPristineDefault(value: string | null | undefined, defaultValue: string): boolean {
  const v = (value ?? '').trim()
  const d = (defaultValue ?? '').trim()
  return !!v && !!d && v === d
}

/**
 * 切换运行时：当前值仍是空 / 上一个运行时的自动默认值时才换成新默认值；
 * 自定义命令原样保留。否则「选完运行时再改命令，手一抖换运行时」会静默丢输入。
 */
export function nextExecOnRuntimeChange(
  current: string | null | undefined,
  previousDefault: string,
  nextDefault: string,
): string {
  const cur = (current ?? '').trim()
  const base = (previousDefault ?? '').trim()
  if (!cur || isPristineDefault(cur, base)) return (nextDefault ?? '').trim()
  return current ?? ''
}
