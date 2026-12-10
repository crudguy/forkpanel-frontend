/**
 * 服务详情页操作按钮（启动 / 停止 / 重启）的禁用判定，抽成纯函数「单一事实源」。
 *
 * 为什么抽出来：之前「停止按钮在已停止时不禁用」这类联动缺陷，根因就是这层
 * 状态↔按钮的映射散在模板里各写各的（`state === 'active'` / `stopDisabled(s)`），
 * 加状态或改规则时极易漏改一处。抽到一处后，组件渲染、负向单测都从它取数，
 * 且能直接单测锁死「状态 ↔ 按钮可用性」的矩阵（见 serviceActionState.test.ts）。
 *
 * 判定依据 =「用户可见状态」（与 serviceStateLabel 同口径的 systemd 状态字符串），
 * 叠加「当前正在进行中的操作」：
 *  - active                  运行中     → 启动无意义禁用；停止/重启可用
 *  - inactive / failed       已停止     → 停止无可停禁用；启动/重启可用
 *  - activating              启动中     → 停止**可用**（长启动可手动中断），启动/重启禁用
 *  - deactivating            停止中     → 停止已在执行，三者都禁用
 *  - 启动 / 重启请求在途                 → 停止**可用**（手动中断），启动/重启禁用
 *  - 停止请求在途                       → 停止禁用（已在停），启动/重启禁用
 *  - 叠加规则：无管理权限一律禁用；sshd/ssh 永不许停止（防失联，双保险）。
 */
export type ServiceActionKind = 'start' | 'stop' | 'restart' | 'enable' | null

export interface ServiceActionFlags {
  name: string
  state: string
  managed: boolean
  canManage: boolean
  /** 当前正在进行中的操作；null 表示空闲（enable 等非启停操作也占位） */
  busyAction: ServiceActionKind
}

export interface ServiceActionDisabled {
  start: boolean
  stop: boolean
  restart: boolean
  /** 停止被禁用是否因为 sshd 规则（与禁用判定同源，供 tooltip 使用） */
  ssh: boolean
}

export function serviceActionDisabled(f: ServiceActionFlags): ServiceActionDisabled {
  const running = f.state === 'active'
  const activating = f.state === 'activating'
  const deactivating = f.state === 'deactivating'
  const transitioning = activating || deactivating
  const busy = f.busyAction !== null
  // 启动 / 重启在途时停止是可用的：这正是「长耗时启动允许用户中断」的入口。
  const interruptible = f.busyAction === 'start' || f.busyAction === 'restart'
  // sshd/ssh 永不许停止：防失联。后端也会拒绝，此处是前端双保险。
  const ssh = f.name === 'sshd' || f.name === 'ssh'

  const start = !f.canManage || busy || running || transitioning
  const stop = !f.canManage || ssh || deactivating
    || (busy && !interruptible)
    || (!running && !activating && !interruptible)
  const restart = !f.canManage || busy || transitioning

  return { start, stop, restart, ssh }
}
