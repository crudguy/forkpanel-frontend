import { describe, expect, it } from 'vitest'
import { READINESS_IDS, READINESS_ITEMS, readinessSummary } from './readiness'

describe('readiness checklist (P1-10)', () => {
  it('固定 6 项且顺序稳定（与后端/openapi 对齐）', () => {
    expect(READINESS_IDS).toEqual([
      'owner_created', 'reverse_proxy', 'tls', 'mfa', 'restore_drill', 'alert_watch',
    ])
    expect(READINESS_ITEMS.map(i => i.id)).toEqual(READINESS_IDS)
    expect(new Set(READINESS_IDS).size).toBe(READINESS_IDS.length)
    for (const it of READINESS_ITEMS) {
      expect(it.label.length).toBeGreaterThan(0)
      expect(it.hint.length).toBeGreaterThan(0)
    }
  })

  it('MFA 项直达安全基线的两步验证模块（不是泛泛的 /settings）', () => {
    const mfa = READINESS_ITEMS.find(i => i.id === 'mfa')
    expect(mfa?.action?.to).toBe('/firewall/baseline#mfa-card')
  })

  it('全勾才算 ready；缺项/空值都算未就绪', () => {
    expect(readinessSummary(null)).toEqual({ checked: 0, total: 6, ready: false })
    expect(readinessSummary({})).toEqual({ checked: 0, total: 6, ready: false })
    expect(readinessSummary({
      owner_created: true, reverse_proxy: true, tls: true, mfa: true, restore_drill: true, alert_watch: false,
    })).toEqual({ checked: 5, total: 6, ready: false })
    expect(readinessSummary({
      owner_created: true, reverse_proxy: true, tls: true, mfa: true, restore_drill: true, alert_watch: true,
    })).toEqual({ checked: 6, total: 6, ready: true })
  })

  it('未知/脏字段不影响计数（只认白名单）', () => {
    const checks = {
      owner_created: true, reverse_proxy: false, tls: false, mfa: false, restore_drill: false, alert_watch: false,
      nope: true,
    } as any
    expect(readinessSummary(checks)).toEqual({ checked: 1, total: 6, ready: false })
  })
})
