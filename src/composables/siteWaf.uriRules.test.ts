import { describe, it, expect } from 'vitest'
import {
  toDraft, draftDirty, draftWafSeg, applyBaseline, hasConflict,
  normalizeUriRules, validateUriRulesInput, type Draft,
} from './siteWaf'
import type { Site } from '@/api/types'

/** 夹具只填被测字段（值保持生产形态）。 */
const site = (p: Partial<Site> = {}): Site =>
  ({
    id: 1, name: 'a.com', domains: ['a.com'], root: '/var/www/a',
    kind: 'static', enabled: true, waf_enabled: false, waf_profile: 'basic',
    waf_rate_per_sec: 0, waf_burst: 0, waf_conn_max: 0, waf_observe: false,
    waf_uri_rate_rules: [], waf_conn_idle_timeout: null, waf_method_allow: [], upstreams: null, fpm: null, ip_allow: null, ip_deny: null,
    ...p,
  }) as Site

const draft = (p: Partial<Draft> = {}): Draft => ({
  on: true, profile: 'basic', rate: 0, burst: 0, conn: 0, connIdle: 0, methodAllow: [], observe: false,
  uriRules: [], ipAllow: '', ipDeny: '', ...p,
})

describe('validateUriRulesInput：路径限速表单即时校验', () => {
  it('空列表与合法规则通过', () => {
    expect(validateUriRulesInput([])).toBe('')
    expect(validateUriRulesInput([
      { prefix: '/api', rate_per_sec: 5, burst: 10 },
      { prefix: '/', rate_per_sec: 100, burst: 0 },
    ])).toBe('')
  })

  it('路径必须以 / 开头', () => {
    expect(validateUriRulesInput([{ prefix: 'api', rate_per_sec: 5, burst: 0 }])).toContain('必须以 / 开头')
  })

  it('限速 1~1000、突发桶 0~10000', () => {
    expect(validateUriRulesInput([{ prefix: '/api', rate_per_sec: 0, burst: 0 }])).toContain('1 ~ 1000')
    expect(validateUriRulesInput([{ prefix: '/api', rate_per_sec: 1001, burst: 0 }])).toContain('1 ~ 1000')
    expect(validateUriRulesInput([{ prefix: '/api', rate_per_sec: 5, burst: 10001 }])).toContain('0 ~ 10000')
  })

  it('同一前缀重复拒绝（尾斜杠归一化后仍算重复）', () => {
    expect(validateUriRulesInput([
      { prefix: '/api', rate_per_sec: 5, burst: 0 },
      { prefix: '/api/', rate_per_sec: 9, burst: 0 },
    ])).toContain('重复')
  })

  it('normalizeUriRules：排序、去重、null 落空数组', () => {
    expect(normalizeUriRules(null)).toEqual([])
    expect(normalizeUriRules([
      { prefix: '/z', rate_per_sec: 5, burst: 0 },
      { prefix: '/a', rate_per_sec: 10, burst: 20 },
    ])).toEqual([
      { prefix: '/a', rate_per_sec: 10, burst: 20 },
      { prefix: '/z', rate_per_sec: 5, burst: 0 },
    ])
  })
})

describe('toDraft / draftDirty：路径限速规则进草稿与判脏', () => {
  it('toDraft 对 waf_uri_rate_rules 为 null 时落空数组', () => {
    expect(toDraft(site({ waf_uri_rate_rules: null })).uriRules).toEqual([])
  })

  it('★ 路径限速规则增删改都必须判脏（否则勾了不出「应用」按钮）', () => {
    const s = site({ waf_enabled: true })
    const r = [{ prefix: '/api', rate_per_sec: 5, burst: 10 }]
    expect(draftDirty(s, draft({ uriRules: r }))).toBe(true)
    const withRule = site({ waf_enabled: true, waf_uri_rate_rules: r })
    expect(draftDirty(withRule, draft({ uriRules: [] }))).toBe(true)
    expect(draftDirty(withRule, draft({ uriRules: r }))).toBe(false)
    expect(draftDirty(withRule, draft({ uriRules: [{ prefix: '/api', rate_per_sec: 9, burst: 10 }] }))).toBe(true)
  })

  it('★ 路径限速规则只换顺序/去重不算改动', () => {
    const r = [
      { prefix: '/api', rate_per_sec: 5, burst: 10 },
      { prefix: '/dl', rate_per_sec: 2, burst: 0 },
    ]
    const s = site({ waf_enabled: true, waf_uri_rate_rules: r })
    expect(draftDirty(s, draft({ uriRules: [...r].reverse() }))).toBe(false)
  })

  it('★ WAF 关着时路径限速规则差异不算脏（关着不会下发）', () => {
    const off = site({ waf_enabled: false })
    expect(draftDirty(off, draft({ on: false, uriRules: [{ prefix: '/api', rate_per_sec: 5, burst: 0 }] })))
      .toBe(false)
  })
})

describe('draftWafSeg：uri_rate_rules 恒下发与规范化', () => {
  it('★ uri_rate_rules 必须恒下发（空数组也要发，否则无法清空已有路径规则）', () => {
    // 后端 PATCH 语义：省略 = 保留，显式空数组 = 清空。若这里省略空数组，
    // 用户删掉全部路径限速规则后点「应用」会静默无效——又是一个假控件。
    const rules = [{ prefix: '/api', rate_per_sec: 5, burst: 10 }]
    expect(draftWafSeg(draft({ uriRules: rules }))).toMatchObject({ uri_rate_rules: rules })
    expect(draftWafSeg(draft({ uriRules: [] }))).toMatchObject({ uri_rate_rules: [] })
  })

  it('★ uri_rate_rules 下发前按 prefix 排序去重（与后端规范化口径一致）', () => {
    const seg = draftWafSeg(draft({ uriRules: [
      { prefix: '/z', rate_per_sec: 5, burst: 0 },
      { prefix: '/a', rate_per_sec: 10, burst: 20 },
      { prefix: '/z', rate_per_sec: 99, burst: 99 },
    ] }))
    expect(seg).toMatchObject({ uri_rate_rules: [
      { prefix: '/a', rate_per_sec: 10, burst: 20 },
      { prefix: '/z', rate_per_sec: 5, burst: 0 },
    ] })
  })
})

describe('applyBaseline / hasConflict：路径限速规则冲突检测', () => {
  it('★ 别处改了路径限速规则要判冲突', () => {
    const base = site()
    expect(hasConflict(base, site({ waf_uri_rate_rules: [{ prefix: '/api', rate_per_sec: 5, burst: 0 }] })))
      .toBe(true)
  })

  it('路径限速规则只换顺序不算冲突', () => {
    const r = [
      { prefix: '/api', rate_per_sec: 5, burst: 0 },
      { prefix: '/dl', rate_per_sec: 2, burst: 0 },
    ]
    const base = site({ waf_uri_rate_rules: r })
    expect(hasConflict(base, site({ waf_uri_rate_rules: [...r].reverse() }))).toBe(false)
  })
})
