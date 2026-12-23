import type { ReadinessCheckId } from '@/api/types'

export interface ReadinessItem {
  id: ReadinessCheckId
  label: string
  hint: string
  action?: { label: string; to: string }
}

/** P1-10 首启就绪清单：顺序与后端 CHECK_IDS / openapi 保持一致。 */
export const READINESS_ITEMS: ReadinessItem[] = [
  { id: 'owner_created',  label: '已创建 owner 管理员并妥善保管凭据', hint: '不要用默认口令长期运行；管理员会话等同 root。', action: { label: '用户管理', to: '/users' } },
  { id: 'reverse_proxy',  label: '已通过反向代理/回环暴露，而非直接公网监听', hint: '默认 localhost_only=true；长期公网访问走反代，不要手改 bind。' },
  { id: 'tls',            label: '已启用 TLS（反代终结或直连证书）', hint: 'HTTPS 终结后设置 PANEL_TLS=1，cookie 才带 Secure。' },
  { id: 'mfa',            label: 'owner 已启用 MFA', hint: '降低管理员会话被盗后的接管风险。', action: { label: '去设置', to: '/firewall/baseline#mfa-card' } },
  { id: 'restore_drill',  label: '已完成一次恢复演练（含 master.key + 备份）', hint: '密钥与备份缺一不可；只验证明文产物不算演练。' },
  { id: 'alert_watch',    label: '告警通道已配置并确认有人盯守', hint: '配置 webhook 后用 `panel alert test` 验证可达。' },
]

export const READINESS_IDS: ReadinessCheckId[] = READINESS_ITEMS.map(i => i.id)

export function readinessSummary(checks: Partial<Record<ReadinessCheckId, boolean>> | null | undefined) {
  const total = READINESS_IDS.length
  let checked = 0
  for (const id of READINESS_IDS) if (checks?.[id]) checked++
  return { checked, total, ready: total > 0 && checked === total }
}
