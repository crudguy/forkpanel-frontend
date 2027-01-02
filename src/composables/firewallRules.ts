/**
 * 防火墙规则表单的纯逻辑（端口解析 + SSH 失联判定 + 确认文案）。
 *
 * 为什么单独一个文件：`vitest.config.ts` 只收 `src/**\/*.test.ts`，逻辑写在
 * `.vue` 里没法测（本仓已因此漏过一版静默失败）。这里只放可单测的纯函数。
 */

export type FirewallAction = 'allow' | 'deny' | 'reject'

export interface PortParse {
  ok: boolean
  msg?: string
  singles: number[]
  ranges: Array<[number, number]>
  all: boolean
}

const fail = (msg: string): PortParse => ({ ok: false, msg, singles: [], ranges: [], all: false })

/** 解析 "80,443,8000-8100,all"，口径与后端 `parse_ports` 一致。 */
export function parsePorts(raw: string, action: FirewallAction): PortParse {
  const verb = action === 'allow' ? '放行' : '封禁'
  const toks = raw.split(',').map(t => t.trim()).filter(Boolean)
  if (!toks.length) return fail(`请填写要${verb}的端口`)
  const singles: number[] = []
  const ranges: Array<[number, number]> = []
  let all = false
  for (const t of toks) {
    if (t === 'all' || t === '*') { all = true; continue }
    if (/^\d+$/.test(t)) {
      const n = Number(t)
      if (n < 1 || n > 65535) return fail(`端口 ${t} 超出范围（1-65535）`)
      singles.push(n)
      continue
    }
    const m = /^(\d+)-(\d+)$/.exec(t)
    if (!m) return fail(`无法识别的端口「${t}」（支持单端口或范围，如 80 或 8000-8100）`)
    const a = Number(m[1]), b = Number(m[2])
    if (a < 1 || b > 65535 || a > b) return fail(`端口范围 ${t} 无效`)
    ranges.push([a, b])
  }
  return { ok: true, singles, ranges, all }
}

export interface ApplyConfirm {
  title: string
  detail: string
  danger: boolean
}

/** 确认弹窗文案。命中 SSH 时必须把失联后果说透，不能只写「确定吗」。 */
export function applyConfirm(
  action: FirewallAction, ports: string, source: string, hitsSsh: boolean,
): ApplyConfirm {
  const verb = action === 'allow' ? '放行' : '封禁'
  const list = ports.split(',').map(t => t.trim()).filter(Boolean).join('、')
  const src = source.trim() ? `（来源：${source.trim()}）` : '（来源：任意）'
  // 放行端口即使命中 SSH 也不是高危：只有 deny/reject 才会失联。
  // 调用方可能粗心地把「端口命中」直接传进来，这里必须自己按动作收敛。
  if (action === 'allow' || !hitsSsh) {
    return { title: `确认${verb}端口`, detail: `将${verb}端口：${list}${src}`, danger: false }
  }
  return {
    title: '确认封禁 SSH 端口（须迁移）',
    detail: `将封禁端口：${list}${src}。其中命中当前生效的 SSH 端口，直接封禁会导致失联。请填写另一个未被封禁的端口，面板会先迁移并放行它、再封禁旧端口；任一步失败自动回滚。封禁已迁移走的旧端口不需要迁移。`,
    danger: true,
  }
}

/** 禁用当前 SSH 端口必须去安全页迁移，防火墙页不再提供封禁表单。 */
export const SSH_DISABLE_HINT =
  '当前生效的 SSH 端口不能在这里删除：请到【安全】页修改 SSH 端口，' +
  '面板会自动放行新端口并删除旧端口放行。'

/** toast 文案：区分放行 / 封禁，不能封禁成功也报「已放行」。 */
export function applyToast(action: FirewallAction, ports: string, added: number): string {
  const verb = action === 'allow' ? '放行' : '封禁'
  return added > 0 ? `已${verb}端口 ${ports}` : `端口 ${ports} 已在${verb}列表中`
}

/** 本机监听端口的入站状态。只读观察值，不对应任何可删除的规则。 */
export type PortExposure =
  | 'explicit-allow' | 'explicit-deny' | 'by-source'
  | 'default-allow' | 'default-deny' | 'firewall-off' | 'unknown'

export interface ExposureRule { ports: string; action: string; source?: string | null }

/**
 * 计算某端口当前的入站状态：先看面板显式规则，再看链默认策略。
 *
 * 判据优先级：显式封禁 > 带来源规则（只对特定来源成立，不能说成全局）> 显式放行
 * > 防火墙未启用（已知原因，不等同于“读不到”）> 默认策略。
 * 读不到默认策略时返回 unknown——绝不把"未知"渲染成"放行"。
 *
 * `firewallActive` 为 `false`（已确认防火墙未启用）时没有生效的默认策略，
 * 不能报成「读不到」——那是读取失败；面板防火墙未接管时对外可达性取决于
 * 云安全组等外部策略，所以如实标为「未启用防火墙」而不是放行/拒绝。
 */
export function portExposure(
  port: number, rules: ExposureRule[], defaultPolicy: string | null,
  firewallActive: boolean | null = null,
): PortExposure {
  let deny = false, allow = false, bySource = false
  for (const r of rules) {
    const act: FirewallAction | null =
      r.action === 'allow' ? 'allow'
      : r.action === 'deny' || r.action === 'reject' ? 'deny'
      : null
    if (!act) continue
    const p = parsePorts(r.ports, act)
    if (!p.ok) continue
    const hit = p.all || p.singles.includes(port) || p.ranges.some(([a, b]) => port >= a && port <= b)
    if (!hit) continue
    if (r.source?.trim()) { bySource = true; continue }
    if (act === 'deny') deny = true; else allow = true
  }
  if (deny) return 'explicit-deny'
  if (bySource) return 'by-source'
  if (allow) return 'explicit-allow'
  if (firewallActive === false) return 'firewall-off'
  if (defaultPolicy === 'accept') return 'default-allow'
  // ufw 上报的是 deny，nft 是 drop；两者都是「未显式放行即禁用」。
  // 只认 drop/reject 会把 ufw 机器上的端口错报成「状态未知」。
  if (defaultPolicy === 'drop' || defaultPolicy === 'deny' || defaultPolicy === 'reject') return 'default-deny'
  return 'unknown'
}

/** 状态文案与色调：默认放行是风险项，用品牌橙（primary）而不是 ok，避免虚假安全感。 */
export function portExposureLabel(e: PortExposure): { text: string; tone: string } {
  switch (e) {
    case 'explicit-allow': return { text: '显式放行', tone: 'ok' }
    case 'explicit-deny': return { text: '显式封禁', tone: 'danger' }
    case 'by-source': return { text: '按来源区分', tone: 'info' }
    case 'default-allow': return { text: '默认放行', tone: 'primary' }
    case 'default-deny': return { text: '默认拒绝', tone: 'ok' }
    case 'firewall-off': return { text: '未启用防火墙', tone: 'primary' }
    case 'unknown': return { text: '状态未知', tone: 'dim' }
  }
}
