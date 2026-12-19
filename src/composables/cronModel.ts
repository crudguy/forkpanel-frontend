/**
 * 计划任务的纯规则（CronView.vue 用）。
 *
 * 为什么单独一个模块：这些判据散在 SFC 里时 vitest 收不到（本项目无 vue 插件），
 * 只能靠手点验证。抽出来后「前端先拦一次 400」「失败徽标不能显示成警告」
 * 「超时范围新建/编辑同值」都有测试钉住，而不是只活在注释里。
 *
 * ⚠ 三头对齐守卫把 `interface Job` / `function defaultForm()` / `const editForm = ref(`
 * 钉在 CronView.vue 里（后端 struct ↔ OpenAPI schema ↔ 前端表单），所以这里只提供
 * 字段集合之外的规则，不接管任何表单对象本身。
 */
import type { CronRun } from '@/api/types'

/** Webhook 事件子集：与后端同口径，顺序稳定（后端也会 sort/dedup）。 */
export const WEBHOOK_EVENTS = ['start', 'success', 'failure'] as const
export type WebhookEvent = typeof WEBHOOK_EVENTS[number]

/** 超时范围：新建与编辑共用，避免「新建能过、编辑被拒」。 */
export const TIMEOUT_MIN = 1
export const TIMEOUT_MAX = 604800
export const TIMEOUT_ERR = `超时需为 ${TIMEOUT_MIN}-${TIMEOUT_MAX} 之间的整数（秒）`

/**
 * 名称格式判据——与后端 `panel_core::rules::is_valid_path_segment` 同口径
 * （字母数字、下划线、连字符；会作为 crontab 里的标识）。
 *
 * 前端先拦一遍不是为了「替代后端」，而是因为只靠后端时用户要等一次 400 才知道
 * 规则是什么。按项目约定，新增拒绝类约束必须「后端判定 + 前端提交前拦 + 文案提示」
 * 三处同步，缺一处就会变成「只见 400 不知改哪」。
 */
const NAME_RE = /^[A-Za-z0-9_-]+$/
export function nameIssue(name: string): string | null {
  const v = name.trim()
  if (!v) return '请填写名称'
  if (!NAME_RE.test(v)) return '名称只允许字母、数字、下划线与连字符（会作为 crontab 标识）'
  return null
}

/**
 * 「上次执行结果」徽标配色。
 *
 * 后端 `run_outcome` 只产出三种形态：`ok` / `exit N` / `killed：…`，只有 `ok` 算成功，
 * 其余（含 exit 0 以外的任何退出码、被信号杀掉）一律红色失败。
 * ⚠ 不能直接借用 `taskStateBadge`：它的入参是 queued/running/… 六态，
 * 传 `exit 1` 会落到默认的 badge-warn（黄色）——失败显示成「警告」，与任务中心的
 * 红色失败徽标不一致。
 */
export function lastStatusBadge(s: string): string {
  return s === 'ok' ? 'badge-ok' : 'badge-danger'
}

/** 事件勾选：保证返回的是已知键，且顺序稳定（后端也会 sort/dedup）。 */
export function normalizeEvents(events: string[]): WebhookEvent[] {
  return WEBHOOK_EVENTS.filter(e => events.includes(e))
}
export function toggleEvent(events: WebhookEvent[], e: WebhookEvent): WebhookEvent[] {
  return normalizeEvents(events.includes(e) ? events.filter(x => x !== e) : [...events, e])
}

/** state 是真相；exit_code 只是补充（被信号杀掉时为 null，不谎报成 0）。 */
export function runStateText(r: CronRun): string {
  if (r.state === 'ok') return `成功 · exit ${r.exit_code ?? 0}`
  if (r.state === 'failed') return r.exit_code == null ? '失败 · 无退出码' : `失败 · exit ${r.exit_code}`
  return r.state
}

/** 未结束不伪造耗时。 */
export function runDuration(r: CronRun): string {
  if (r.started_at == null || r.finished_at == null) return '—'
  const sec = Math.max(0, r.finished_at - r.started_at)
  if (sec < 60) return `${sec}s`
  return sec % 60 === 0 ? `${Math.floor(sec / 60)}m` : `${Math.floor(sec / 60)}m ${sec % 60}s`
}
