/**
 * 全局版本监听：面板被**任何来源**升级（右上角点击、设置页、面板终端、SSH、
 * 直连）后，在线页面自动刷新到新前端，不再停留在旧版本胶囊/旧能力位上。
 *
 * 为什么是客户端轮询而不是后端推送：升级会 `systemctl restart panel`，所有 SSE /
 * WebSocket 连接都会被切断，推送通道本身活不到"升级完成"那一刻。`/api/v1/version`
 * 是公开端点且不读会话，正好可以在服务恢复的第一时间被探到；会话本身落在 sessions
 * 表并能由 `get_or_restore` 在重启后恢复，因此刷新后无需重新登录。
 *
 * 首次成功探测只建立基线，不刷新：否则刚打开页面就会因为"基线为空 != 当前版本"
 * 立刻 reload。只有后续签名变化才触发刷新；`build`（CI commit sha）也进签名，
 * 覆盖"版本号没变但发行包重建"的场景。
 */
import { api } from '@/api/client'
import { API } from '@/api/endpoints'
import { usePolling } from './usePolling'
import { reloadOnce } from './serviceResume'

/** 20s 一轮：升级通常在分钟级完成，隐藏标签会自动暂停，回可见立即补探。 */
const VERSION_POLL_MS = 20_000

export function versionSignature(v: { app?: string | null; build?: string | null } | null | undefined): string {
  return `${v?.app ?? ''}@${v?.build ?? ''}`
}

export interface VersionWatchOptions {
  /** 仅测试注入；生产用全局 reloadOnce 去重刷新。 */
  onReload?: () => void
  intervalMs?: number
}

export function usePanelVersionWatch(opts: VersionWatchOptions = {}) {
  const reload = opts.onReload ?? reloadOnce
  let baseline: string | null = null

  return usePolling({
    ms: opts.intervalMs ?? VERSION_POLL_MS,
    fn: async () => {
      const v = await api.get<{ app: string; build?: string }>(API.version())
      const sig = versionSignature(v)
      if (baseline === null) { baseline = sig; return }
      if (sig === baseline) return
      baseline = sig
      reload()
    },
    onError: () => {
      // 升级/重启期间 /version 短暂不可达是预期，不打扰用户；
      // usePolling 自带 2/4/8/16 倍退避，服务恢复后的下一次探测仍会执行。
    },
  })
}
