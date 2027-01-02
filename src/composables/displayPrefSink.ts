/**
 * 显示偏好写服务端的「出口」（045）。
 *
 * 为什么单独一个小模块：各本机偏好模块（theme / nav / useTablePrefs / useTableControls）
 * 需要在用户操作时触发 PATCH，而它们的 server 同步编排在 useDisplayPrefs.ts 里，
 * 后者又要 import 这些模块来读写本机值。让前者直接 import 后者会形成环。
 * 这里只放一个可替换的回调，双方都只依赖它，环就断了。
 *
 * 只在**用户操作**的 setter 里 emit；服务端值写回本机的 apply* 一律不 emit，
 * 否则登录同步会把服务端刚下发的值原样 PATCH 回去（无意义且可能覆盖并发修改）。
 */
export type DisplayPrefPatch = Record<string, unknown>

type Sink = (patch: DisplayPrefPatch) => void

let sink: Sink | null = null

/** 登录态切换时由 useDisplayPrefs 设置 / 清除。null = 只写本机，不发请求。 */
export function setDisplayPrefSink(fn: Sink | null) {
  sink = fn
}

/** 用户改了某个显示偏好。未登录时静默丢弃（本机 setter 已经生效）。 */
export function emitDisplayPref(patch: DisplayPrefPatch) {
  sink?.(patch)
}
