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
  ip_allow: ['1.2.3.4', '10.0.0.0/8'],
  ip_deny: ['5.6.7.8'],
  created_at: 0,
  updated_at: 0,
  ...p,
})

describe('wafTemplateModel · 表单默认值', () => {
  it('emptyTplForm 每次都是新对象，且新模板默认基础档 / 全 0', () => {
    const a = emptyTplForm()
    expect(a).toEqual({ name: '', profile: 'basic', rate: 0, burst: 0, conn: 0, ipAllow: '', ipDeny: '' })
    a.name = '脏值'
    expect(emptyTplForm().name).toBe('')
  })
})

describe('wafTemplateModel · 编辑回填', () => {
  it('tplFormOf 把数组按展示口径回填，数值 null 兜 0', () => {
    expect(tplFormOf(tpl())).toEqual({
      name: '标准防护', profile: 'strict', rate: 20, burst: 40, conn: 100,
      ipAllow: '1.2.3.4, 10.0.0.0/8', ipDeny: '5.6.7.8',
    })
    const bare = tpl({ conn_max: 0, ip_allow: [], ip_deny: [] })
    expect(tplFormOf(bare).conn).toBe(0)
    expect(tplFormOf(bare).ipAllow).toBe('')
    expect(tplFormOf(bare).ipDeny).toBe('')
  })
})

describe('wafTemplateModel · 请求体（PATCH 全量替换）', () => {
  it('七个字段一个不少；名称 trim，空数值归一为 0', () => {
    expect(tplFormToBody({
      name: '  我的模板  ', profile: 'basic', rate: 0, burst: 0, conn: 0,
      ipAllow: '1.2.3.4', ipDeny: '',
    })).toEqual({
      name: '我的模板', profile: 'basic', rate_per_sec: 0, burst: 0, conn_max: 0,
      ip_allow: '1.2.3.4', ip_deny: '',
    })
  })

  it('有值时逐字透传，不把 IP 字符串归一成逗号拼接（模板口径由后端存数组）', () => {
    expect(tplFormToBody({
      name: 't', profile: 'strict', rate: 12, burst: 24, conn: 50,
      ipAllow: '1.2.3.4 10.0.0.0/8', ipDeny: '5.6.7.8, 9.9.9.9',
    })).toEqual({
      name: 't', profile: 'strict', rate_per_sec: 12, burst: 24, conn_max: 50,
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
