import { describe, it, expect } from 'vitest'
import { validateIdleTimeout, toDraft, draftWafSeg } from './siteWaf'
import type { Site } from '@/api/types'

/** 夹具只填被测字段（值保持生产形态）。 */
const site = (p: Partial<Site> = {}): Site =>
  ({
    id: 1, name: 'a.com', domains: ['a.com'], root: '/var/www/a',
    kind: 'static', enabled: true, waf_enabled: true, waf_profile: 'basic',
    waf_rate_per_sec: 0, waf_burst: 0, waf_conn_max: 0, waf_observe: false,
    waf_uri_rate_rules: [], waf_conn_idle_timeout: null, waf_method_allow: [], upstreams: null, fpm: null, ip_allow: null, ip_deny: null,
    ...p,
  }) as Site

describe('validateIdleTimeout：空闲连接超时表单即时校验（049）', () => {
  it('0 与 1~300 的整数通过（0 = 不覆盖）', () => {
    expect(validateIdleTimeout(0)).toBe('')
    expect(validateIdleTimeout(1)).toBe('')
    expect(validateIdleTimeout(300)).toBe('')
  })

  it('越界与非整数拒绝（后端 WAF_CONN_IDLE_MAX 会 400）', () => {
    expect(validateIdleTimeout(-1)).toContain('0 ~ 300')
    expect(validateIdleTimeout(301)).toContain('0 ~ 300')
    expect(validateIdleTimeout(1.5)).toContain('0 ~ 300')
    expect(validateIdleTimeout(Number.NaN)).toContain('0 ~ 300')
  })
})

describe('connIdle：空闲超时随草稿恒下发（0 也发，确保可清空）', () => {
  it('toDraft 对 waf_conn_idle_timeout 为 null 时落 0', () => {
    expect(toDraft(site({ waf_conn_idle_timeout: null })).connIdle).toBe(0)
    expect(toDraft(site({ waf_conn_idle_timeout: 20 })).connIdle).toBe(20)
  })

  it('★ conn_idle_timeout 必须恒下发（0 也要发），否则清空旧值会静默失效', () => {
    expect(draftWafSeg(toDraft(site({ waf_conn_idle_timeout: 20 }))))
      .toMatchObject({ conn_idle_timeout: 20 })
    expect(draftWafSeg(toDraft(site({ waf_conn_idle_timeout: null }))))
      .toMatchObject({ conn_idle_timeout: 0 })
  })
})
