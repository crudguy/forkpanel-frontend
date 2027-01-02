import { api } from '@/api/client'
import { API } from '@/api/endpoints'

/**
 * 「等面板/机器恢复，然后刷新页面」——升级、重装、重启面板、重启系统四处共用。
 *
 * 四处的等待骨架完全一样：
 *   睡 `intervalMs` → 探一次 `/version` → 判断够不够格刷新 → 到点还没好就提示用户
 * 差异只有三处：**多久探一次**、**什么算恢复**、**超时了复位什么**。此前顶栏
 * （`TopbarMaintenance.vue`）与设置页（`SettingsView.vue`）各写一份，其中
 * `waitForUpgrade` 两份逐字相同、`waitForRestart` 两份逐字相同——改一处漏一处就是
 * 两边行为分叉，而这种分叉只在"刚好在另一页操作"时才看得见，极难发现。
 *
 * 恢复判据刻意写成三种**具名**形态，而不是压成一个布尔开关——它们回答的是三个不同
 * 的问题，混成一个参数后没人能说清"为什么这里要版本号变、那里只要应答"：
 *
 * - `any-response`   「能应答就是好了」的通用形态（仅保留作显式判据，当前生产调用点已
 *                    不再使用：重启面板也要求先观察断连，避免 restart job 失败时旧进程
 *                    仍在应答被误判成已恢复）。
 * - `after-down`     重启面板 / 重启系统：必须先观察到一次断连。若从头到尾没断过连，
 *                    说明重启/reboot 根本没生效（无权限 / 被 polkit 拦 / restart job 失败），
 *                    此时"能应答"不能当恢复的证据——之后的应答才算数。
 * - `version-changed` 升级/重装：要同时容忍两种竞态——①新二进制已落盘但旧进程还没被杀，
 *                    旧进程应答的是**旧版本号**；②进程很快重启完，探测时既没抓到断连、
 *                    版本也已经变了。故判据是 `见过断连 || 版本签名变了`。
 *                    `from` 是升级前的**版本签名**（`app@build`，与全局版本监听同一
 *                    `versionSignature`）：只比版本号时「重装同版本」永远等不到变化，
 *                    重启窗口若没被 2s 轮询抓到断连就会误报等待超时；build 是 CI
 *                    commit sha，重装同版本也会变。
 */

/** 恢复判据。三形态各有明确适用场景，见文件头。 */
export type ResumeRule =
  | { kind: 'any-response' }
  | { kind: 'after-down' }
  /** `from` 为升级前的版本签名（`app@build`，见 versionSignature）；`''` 表示基线未知（见 normVersion 与 isRecovered）。 */
  | { kind: 'version-changed'; from: string }

/**
 * 版本号归一化：去掉首尾空白与可选的 `v` / `V` 前缀，比较的两侧都要过一遍。
 *
 * 为什么必须有：`/version` 返回的是 `env!("CARGO_PKG_VERSION")`（形如 `0.1.0`，
 * 不带前缀），而顶栏版本胶囊显示的是 `v0.1.0`。此前直接用显示值当基线做比较
 * （`waitForUpgrade(appVersion.value)`），于是 `'0.1.0' !== 'v0.1.0'` **恒真**——
 * 升级后第一次探测（2 秒）就 reload，页面回到旧二进制上，看起来像"点了没反应"，
 * 正是这段等待逻辑想避免的假象（3 分钟兜底与 sawDown 两支形同虚设）。
 */
function normVersion(s: string): string {
  return s.trim().replace(/^v/i, '')
}

/** 探测结果够不够格刷新页面。纯函数：不碰 DOM、不看时间，决策表可直接穷举断言。 */
export function isRecovered(rule: ResumeRule, app: string, sawDown: boolean): boolean {
  if (rule.kind === 'any-response') return true
  if (rule.kind === 'after-down') return sawDown
  // 基线未知（`/version` 还没取到 / 取失败时用户就点了升级）不能拿版本号当判据：
  // `'' !== '0.1.0'` 同样恒真，会把"等升级"退化成"立刻刷新"。此时只认断连。
  if (normVersion(rule.from) === '') return sawDown
  return sawDown || normVersion(app) !== normVersion(rule.from)
}

/**
 * 面板版本签名：`app@build`。**唯一来源**——升级/重装的恢复判据（`version-changed`）
 * 与全局版本监听（`usePanelVersionWatch`）共用，避免两处各写一份签名口径。
 *
 * 为什么不只看版本号：重装同版本时 `app` 不变但 `build`（CI commit sha）会变；
 * 只比版本号会把「重装已完成」误判成「没恢复」一直等到超时。缺字段一律回退空串
 * （`app@` / `@`），调用方据此退化处理。
 */
export function versionSignature(v: { app?: string | null; build?: string | null } | null | undefined): string {
  return `${v?.app ?? ''}@${v?.build ?? ''}`
}

/**
 * `GET /version` → 面板版本号（不带 `v` 前缀，与后端 `CARGO_PKG_VERSION` 同格式）。
 * 取不到会照常抛错：调用方按"服务还没起来"处理。
 */
export async function fetchAppVersion(): Promise<string> {
  const v = await api.get<{ app: string }>(API.version())
  return v?.app ?? ''
}

/** `GET /version` → 版本签名（`app@build`），用于升级/重装后的恢复判据与基线。 */
export async function fetchAppSignature(): Promise<string> {
  const v = await api.get<{ app: string; build?: string }>(API.version())
  return versionSignature(v)
}

export interface RecoveryOptions {
  /** 探测服务是否已恢复。**抛错 = 仍不可用**（先退后起期间连接被切断是预期行为）。 */
  probe: () => Promise<string>
  rule: ResumeRule
  /** 两次探测之间的间隔。 */
  intervalMs: number
  /**
   * 总超时。按**总时长**计，不是按探测次数：探测本身卡住时（TCP 超时）也能保证用户
   * 在这么多秒内拿到结论，不会"次数 × 单次超时"叠加成十几分钟。
   */
  timeoutMs: number
  /** 超时仍未恢复：调用方复位自己的 loading 态并给出可执行的排查指令。 */
  onTimeout: () => void
  /** 恢复后执行的刷新动作；生产不传（默认 reload），测试注入以便断言。 */
  onReload?: () => void
}

/**
 * 全局唯一的页面刷新入口：用户主动操作（serviceResume）与后台版本监听
 * （usePanelVersionWatch）都可能判定"该刷新了"，必须共用一把去重锁。
 *
 * 去重窗口 30s 而不是"永久"：锁写在 sessionStorage（关闭标签即清），且带时间戳，
 * 避免某次 reload 被浏览器拦下之后再也不刷新。窗口内重复调用直接返回。
 */
const RELOAD_GUARD_KEY = 'fp-reload-in-progress'
const RELOAD_GUARD_MS = 30_000

export function reloadOnce(): void {
  try {
    // 无 DOM 的运行环境（node 单测）没有 sessionStorage：跳过去重，直接刷新。
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(RELOAD_GUARD_KEY)
      const at = raw === null ? 0 : Number(raw)
      if (Number.isFinite(at) && Date.now() - at < RELOAD_GUARD_MS) return
      sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()))
    }
  } catch {
    // sessionStorage 被禁用（隐私模式/企业策略）时放弃去重：宁可多刷一次，
    // 也不能让用户停在旧版本页面上以为升级没生效。
  }
  location.reload()
}

/**
 * 轮询等到服务恢复后刷新页面；超时则交回 `onTimeout`（不刷新、不抛错）。
 *
 * 刷新后立即返回——页面正在卸载，调用方后续语句不应再执行。
 */
export async function waitForRecovery(opts: RecoveryOptions): Promise<void> {
  const reload = opts.onReload ?? reloadOnce
  let sawDown = false
  const deadline = Date.now() + opts.timeoutMs
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, opts.intervalMs))
    try {
      const app = await opts.probe()
      if (isRecovered(opts.rule, app, sawDown)) {
        reload()
        return
      }
    } catch {
      sawDown = true
    }
  }
  opts.onTimeout()
}
