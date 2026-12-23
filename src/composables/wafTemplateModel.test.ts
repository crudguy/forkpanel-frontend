/**
 * WAF 模板表单纯逻辑单测：PATCH 全量替换 / 默认值单一事实源 / 回填口径。
 */
import { describe, it, expect } from 'vitest'
import {
  emptyTplForm, tplFormOf, tplFormToBody, tplNameError,
} from './wafTemplateModel'
import type { WafTemplate } from '@/api/types'

const tpl = (p: Partial<WafTemplate> = {}): WafTemplate => ({
  id: 7,
  name: '标准防护',
  waf_profile: 'strict',
  rate_per_sec: 20,
  burst: 40,
  conn_max: 100,
  uri_rate_rules: [{ prefix: '/api', rate_per_sec: 5, burst: 10 }],
  conn_idle_timeout: 30,
  method_allow: ['GET', 'POST'],
  ip_allow: ['1.2.3.4', '10.0.0.0/8'],
  ip_deny: ['5.6.7.8'],
  created_at: 0,
  updated_at: 0,
  ...p,
})

describe('wafTemplateModel · 表单默认值', () => {
  it('emptyTplForm 每次都是新对象，且新模板默认基础档 / 全 0 / 空细则', () => {
    const a = emptyTplForm()
    expect(a).toEqual({
      name: '', profile: 'basic', rate: 0, burst: 0, conn: 0,
      connIdle: 0, uriRules: [], methods: [], ipAllow: '', ipDeny: '',
    })
    expect(a.uriRules).not.toBe(emptyTplForm().uriRules)
    a.name = '脏值'
    expect(emptyTplForm().name).toBe('')
  })
})

describe('wafTemplateModel · 编辑回填', () => {
  it('tplFormOf 把数组按展示口径回填，数值 null 兜 0', () => {
    expect(tplFormOf(tpl())).toEqual({
      name: '标准防护', profile: 'strict', rate: 20, burst: 40, conn: 100,
      connIdle: 30, uriRules: [{ prefix: '/api', rate_per_sec: 5, burst: 10 }],
      methods: ['GET', 'POST'],
      ipAllow: '1.2.3.4, 10.0.0.0/8', ipDeny: '5.6.7.8',
    })
    const bare = tpl({ conn_max: 0, ip_allow: [], ip_deny: [] })
    expect(tplFormOf(bare).conn).toBe(0)
    expect(tplFormOf(bare).ipAllow).toBe('')
    expect(tplFormOf(bare).ipDeny).toBe('')
  })

  it('旧模板缺细则字段（051 前的库值）回填为空数组 / 0，不抛错', () => {
    const legacy = tpl({
      uri_rate_rules: undefined as unknown as WafTemplate['uri_rate_rules'],
      conn_idle_timeout: undefined as unknown as number,
      method_allow: undefined as unknown as string[],
    })
    expect(tplFormOf(legacy).uriRules).toEqual([])
    expect(tplFormOf(legacy).methods).toEqual([])
    expect(tplFormOf(legacy).connIdle).toBe(0)
  })
})

describe('wafTemplateModel · 请求体（PATCH 全量替换）', () => {
  it('全部字段一个不少；名称 trim，空数值归一为 0，细则走规范化', () => {
    expect(tplFormToBody({
      name: '  我的模板  ', profile: 'basic', rate: 0, burst: 0, conn: 0,
      connIdle: 0, uriRules: [], methods: [],
      ipAllow: '1.2.3.4', ipDeny: '',
    })).toEqual({
      name: '我的模板', profile: 'basic', rate_per_sec: 0, burst: 0, conn_max: 0,
      conn_idle_timeout: 0, uri_rate_rules: [], method_allow: [],
      ip_allow: '1.2.3.4', ip_deny: '',
    })
  })

  it('有值时逐字透传；方法名与路径规则按运行时口径规范化（顺序不算改动）', () => {
    expect(tplFormToBody({
      name: 't', profile: 'strict', rate: 12, burst: 24, conn: 50,
      connIdle: 30,
      // 方法顺序打乱 + 带一个非法值：normalizeMethods 会排序并丢弃未知项
      methods: ['POST', 'GET', 'TRACE'],
      // 按 prefix 排序（尾斜杠归一由后端 validate_uri_rate_rules 负责）
      uriRules: [
        { prefix: '/download/', rate_per_sec: 3, burst: 0 },
        { prefix: '/api', rate_per_sec: 5, burst: 10 },
      ],
      ipAllow: '1.2.3.4 10.0.0.0/8', ipDeny: '5.6.7.8, 9.9.9.9',
    })).toEqual({
      name: 't', profile: 'strict', rate_per_sec: 12, burst: 24, conn_max: 50,
      conn_idle_timeout: 30,
      uri_rate_rules: [
        { prefix: '/api', rate_per_sec: 5, burst: 10 },
        { prefix: '/download/', rate_per_sec: 3, burst: 0 },
      ],
      method_allow: ['GET', 'POST'],
      ip_allow: '1.2.3.4 10.0.0.0/8', ip_deny: '5.6.7.8, 9.9.9.9',
    })
  })
})

describe('wafTemplateModel · 名称校验', () => {
  it('空白名报错，正常名放行（与保存按钮 disabled 同一判据）', () => {
    expect(tplNameError('   ')).toBe('模板名不能为空')
    expect(tplNameError('  建站防护 ')).toBe('')
  })
})
