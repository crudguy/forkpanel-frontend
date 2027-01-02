import { wafProfileLabel, type Site } from '@/api/types'

/** 列表里 WAF 一列的呈现：未开启单独给警示语义，两档不再共用同一个绿徽章。 */
export interface WafBadge {
  cls: string
  label: string
}

type WafBadgeSite = Pick<Site, 'waf_enabled' | 'waf_profile'>

/**
 * 未开启 = 「未防护」+ 警示色；已开启时 basic / strict 分色，档位文案仍走
 * wafProfileLabel（键是落库值，未知值原样返回）。
 */
export function wafBadge(s: WafBadgeSite): WafBadge {
  if (!s.waf_enabled) return { cls: 'badge-warn', label: '未防护' }
  const profile = s.waf_profile ?? 'basic'
  return {
    cls: profile === 'strict' ? '' : 'badge-ok',
    label: wafProfileLabel(profile),
  }
}

type WafDetailSite = Pick<Site,
  'waf_enabled' | 'waf_profile' | 'waf_rate_per_sec' | 'waf_burst' | 'ip_allow' | 'ip_deny'>

/**
 * 列表单元格 title 与行展开共用的完整摘要：档位 / 限速 / 突发桶 / IP 名单数量。
 * IP 名单独立于 WAF 开关（后端 ip_allow / ip_deny 单独渲染），故未防护时同样列出。
 */
export function wafDetail(s: WafDetailSite): string {
  const parts: string[] = [s.waf_enabled ? wafProfileLabel(s.waf_profile ?? 'basic') : '未防护']
  if (s.waf_enabled && s.waf_rate_per_sec) parts.push(`${s.waf_rate_per_sec}/s`)
  if (s.waf_enabled && s.waf_burst) parts.push(`突发 ${s.waf_burst}`)
  const allow = (s.ip_allow ?? []).length
  const deny = (s.ip_deny ?? []).length
  if (allow) parts.push(`IP 白 ${allow}`)
  else if (deny) parts.push(`IP 黑 ${deny}`)
  return parts.join(' · ')
}

/** 跨站覆盖口径：WAF 页顶部卡片与站点页工具条共用同一出处，避免两处算法漂移。 */
export function wafCoverage(sites: Pick<Site, 'waf_enabled'>[]): {
  total: number
  on: number
  off: number
} {
  const on = sites.filter(s => s.waf_enabled).length
  return { total: sites.length, on, off: sites.length - on }
}

/** 顶部总览卡片的 props 形状（与 MetricCard 的入参一致）。 */
export interface WafSummaryCard {
  label: string
  value: string
  unit: string
  sub: string
  icon: string
  tone: 'ok' | 'warn' | 'cyan' | 'primary'
  progress?: number
}

/**
 * WAF 页顶部四张总览卡片：覆盖 / 档位 / 限速 / 访问控制。
 *
 * 全部由站点现值算出（不额外请求）；`isCaddy` 只影响「限速」卡的文案与色调——
 * 标准 caddy 无 rate_limit，写了也只会让人以为限速生效。
 */
export function wafSummaryCards(
  sites: Pick<Site, 'waf_enabled' | 'waf_profile' | 'waf_rate_per_sec' | 'ip_allow' | 'ip_deny'>[],
  isCaddy: boolean,
): WafSummaryCard[] {
  const { total, off } = wafCoverage(sites)
  const on = sites.filter(s => s.waf_enabled)
  const strict = on.filter(s => s.waf_profile === 'strict').length
  const basic = on.length - strict
  const rated = on.filter(s => (s.waf_rate_per_sec ?? 0) > 0).length
  const acl = sites.filter(s => (s.ip_allow ?? []).length || (s.ip_deny ?? []).length).length
  return [
    { label: 'WAF 开启', value: String(on.length), unit: `/ ${total} 站`,
      sub: off ? `${off} 站未开启` : '全部站点已开启',
      icon: 'shield', tone: 'ok',
      progress: total ? (on.length / total) * 100 : 0 },
    { label: '严格档', value: String(strict), unit: '站',
      sub: `基础 ${basic} · 严格 ${strict}`, icon: 'firewall', tone: 'warn' },
    { label: 'CC 限速', value: String(rated), unit: '站限速',
      sub: isCaddy ? 'caddy 后端暂不支持限速' : `开启 WAF 的 ${on.length} 站中`,
      icon: 'gauge', tone: isCaddy ? 'warn' : 'cyan' },
    { label: '访问控制', value: String(acl), unit: '站设 IP 名单',
      sub: 'IP 白 / 黑名单（IPv4 / CIDR）', icon: 'lock', tone: 'primary' },
  ]
}
