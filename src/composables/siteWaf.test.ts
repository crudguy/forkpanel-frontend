import { describe, it, expect } from 'vitest'
import {
  normIp,
  showIps,
  toDraft,
  draftDirty,
  siteBase,
  draftWafSeg,
  templateWafSeg,
  formWafFromTemplate,
  applyBody,
  applyTemplateBody,
  kindLabel,
  applyBaseline,
  hasConflict,
  normalizeMethods,
  WAF_METHODS,
  type Draft,
} from './siteWaf'
import type { Site, WafTemplate } from '@/api/types'

/**
 * 夹具只填被测字段（Site 有三十多个字段，全填只会淹没意图）。
 * 字段**值**保持生产形态：`ip_allow` 真可为 null、`waf_rate_per_sec` 真可为 null。
 */
const site = (p: Partial<Site> = {}): Site =>
  ({
    id: 1,
    name: 'a.com',
    domains: ['a.com'],
    root: '/var/www/a',
    kind: 'static',
    enabled: true,
    waf_enabled: false,
    waf_profile: 'basic',
    waf_rate_per_sec: 0,
    waf_burst: 0,
    waf_conn_max: 0,
    waf_observe: false,
    waf_uri_rate_rules: [],
    waf_conn_idle_timeout: null,
    waf_method_allow: [],
    upstreams: null,
    fpm: null,
    ip_allow: null,
    ip_deny: null,
    ...p,
  }) as Site

const draft = (p: Partial<Draft> = {}): Draft => ({
  on: true,
  profile: 'basic',
  rate: 0,
  burst: 0,
  conn: 0,
  connIdle: 0,
  methodAllow: [],
  observe: false,
  uriRules: [],
  ipAllow: '',
  ipDeny: '',
  ...p,
})

const tpl = (p: Partial<WafTemplate> = {}): WafTemplate => ({
  id: 1,
  name: '标准防护',
  waf_profile: 'basic',
  rate_per_sec: 0,
  burst: 0,
  conn_max: 0,
  uri_rate_rules: [],
  conn_idle_timeout: 0,
  method_allow: [],
  ip_allow: [],
  ip_deny: [],
  created_at: 0,
  updated_at: 0,
  ...p,
})

describe('normIp：IP 名单提交口径（逗号拼接）', () => {
  it('逗号分隔原样归一', () => {
    expect(normIp('1.2.3.4,5.6.7.8')).toBe('1.2.3.4,5.6.7.8')
  })

  it('空格分隔转成逗号', () => {
    expect(normIp('1.2.3.4 5.6.7.8')).toBe('1.2.3.4,5.6.7.8')
  })

  it('逗号空格混排也归一（用户在编辑器里随手换行/加空格）', () => {
    expect(normIp('1.2.3.4, 5.6.7.8  9.9.9.9')).toBe('1.2.3.4,5.6.7.8,9.9.9.9')
  })

  it('★ 首尾与连续空白不产生空项', () => {
    // 反例：不 filter(Boolean) 的话前端会提交 ",1.2.3.4,"，后端解析出一个空 IP。
    expect(normIp('  1.2.3.4  ')).toBe('1.2.3.4')
    expect(normIp('')).toBe('')
  })
})

describe('showIps：展示口径（逗号空格）', () => {
  it('数组 → 逗号空格拼接', () => {
    expect(showIps(['1.2.3.4', '5.6.7.8'])).toBe('1.2.3.4, 5.6.7.8')
  })

  it('空数组 → 空串（不渲染 n/a 之类的占位）', () => {
    expect(showIps([])).toBe('')
  })
})

describe('toDraft：站点现值 → 草稿', () => {
  it('null 字段落到类型默认值（不是 undefined）', () => {
    expect(toDraft(site({ waf_profile: null, waf_rate_per_sec: null, waf_burst: null, waf_conn_max: null }))).toEqual({
      on: false,
      profile: 'basic',
      rate: 0,
      burst: 0,
      conn: 0,
      connIdle: 0,
      methodAllow: [],
      observe: false,
      uriRules: [],
      ipAllow: '',
      ipDeny: '',
    })
  })

  it('IP 名单按展示口径展开', () => {
    const d = toDraft(site({ ip_allow: ['1.2.3.4', '5.6.7.8'], ip_deny: null }))
    expect(d.ipAllow).toBe('1.2.3.4, 5.6.7.8')
    expect(d.ipDeny).toBe('')
  })

  it('★ 现值与草稿回环一致（toDraft 出来的草稿不该被判脏）', () => {
    const s = site({ waf_enabled: true, waf_rate_per_sec: 50, waf_burst: 100,
      ip_allow: ['1.2.3.4'], ip_deny: ['8.8.8.8'] })
    expect(draftDirty(s, toDraft(s))).toBe(false)
  })
})

describe('draftDirty：是否有未应用的改动', () => {
  it('逐项改动都能判脏', () => {
    const base = site({ waf_enabled: true, waf_profile: 'basic', waf_rate_per_sec: 10, waf_burst: 20 })
    expect(draftDirty(base, draft({ profile: 'strict' }))).toBe(true)
    expect(draftDirty(base, draft({ rate: 30 }))).toBe(true)
    expect(draftDirty(base, draft({ burst: 40 }))).toBe(true)
    expect(draftDirty(base, draft({ on: false }))).toBe(true)
  })

  it('★ IP 只换了分隔符不算改动（先归一再比）', () => {
    // 反例：直接比字符串，"1.2.3.4, 5.6.7.8" 与 "1.2.3.4 5.6.7.8" 会被当成改动，
    // 「应用」按钮为一个提交时完全等价的差异而亮起。
    // 夹具必须让**开关一致**（site 默认 waf_enabled:false、draft 默认 on:true，
    // 否则开关本身就判脏，IP 那条断言会被它盖住 —— 包括本该为 true 的那条也假绿）
    const s = site({ waf_enabled: true, ip_allow: ['1.2.3.4', '5.6.7.8'] })
    expect(draftDirty(s, draft({ ipAllow: '1.2.3.4 5.6.7.8' }))).toBe(false)
    expect(draftDirty(s, draft({ ipAllow: '1.2.3.4,5.6.7.8' }))).toBe(false)
    expect(draftDirty(s, draft({ ipAllow: '1.2.3.4' }))).toBe(true)
    const s2 = site({ waf_enabled: true })
    expect(draftDirty(s2, draft({ ipDeny: '8.8.8.8,  9.9.9.9' }))).toBe(true)
  })

  it('★ 关闭时不比较 profile/rate/burst（关着的话这些值不会下发）', () => {
    // 反例：漏掉 `d.on &&` 的话，WAF 开着改成关着之后，用户怎么拨 profile 按钮都亮着，
    // 点了却什么也没改 —— 典型的"能点但没生效"。
    const off = site({ waf_enabled: false, waf_profile: 'basic', waf_rate_per_sec: 0 })
    const d = draft({ on: false, profile: 'strict', rate: 999, burst: 999 })
    expect(draftDirty(off, d)).toBe(false)
  })

  it('★ 关闭时 IP 改动仍然要算（IP 名单与 WAF 开关是两件事）', () => {
    const off = site({ waf_enabled: false })
    expect(draftDirty(off, draft({ on: false, ipAllow: '1.2.3.4' }))).toBe(true)
  })

  it('waf_profile 库值为 null 时草稿 basic 不算改动', () => {
    expect(draftDirty(site({ waf_profile: null, waf_enabled: true }), draft({ profile: 'basic' })))
      .toBe(false)
  })

  it('★ 草稿缺失（未加载/站点刚被删）判为不脏，不拿 undefined 去取属性', () => {
    expect(draftDirty(site(), undefined)).toBe(false)
  })

  it('★ 观察模式切换必须判脏（否则勾了不出「应用」按钮）', () => {
    // 反例：漏比 observe 的话，用户在站点弹窗里改了观察模式、
    // 本页草稿与库值不一致却显示"无改动"，按钮永远置灰 —— 改动永远下发不出去。
    const on = site({ waf_enabled: true, waf_observe: false })
    expect(draftDirty(on, draft({ observe: true }))).toBe(true)
    const obs = site({ waf_enabled: true, waf_observe: true })
    expect(draftDirty(obs, draft({ observe: false }))).toBe(true)
    expect(draftDirty(obs, draft({ observe: true }))).toBe(false)
  })

  it('★ WAF 关着时观察模式的差异不算脏（关着不会下发 observe）', () => {
    const off = site({ waf_enabled: false, waf_observe: false })
    expect(draftDirty(off, draft({ on: false, observe: true }))).toBe(false)
  })
})

describe('siteBase：apply 体公共字段（漏传会清空反代/PHP 后端）', () => {
  it('★ static 不带上反代与 PHP 字段', () => {
    const b = siteBase(site({ kind: 'static' }))
    expect(b.upstreams).toBeUndefined()
    expect(b.fpm).toBeUndefined()
  })

  it('★ proxy 必须带上 upstreams（漏了会把反代后端清空 → 站点 502）', () => {
    const b = siteBase(site({ kind: 'proxy', upstreams: ['127.0.0.1:3000'] }))
    expect(b.upstreams).toEqual(['127.0.0.1:3000'])
    expect(b.fpm).toBeUndefined()
  })

  it('★ php 必须带上 fpm（漏了会把 PHP 后端清空）', () => {
    const b = siteBase(site({ kind: 'php', fpm: 'unix:/run/php/php8.4-fpm.sock' }))
    expect(b.fpm).toBe('unix:/run/php/php8.4-fpm.sock')
    expect(b.upstreams).toBeUndefined()
  })

  it('proxy 的 upstreams 库值为 null 时落空数组（不传 null 给后端）', () => {
    expect(siteBase(site({ kind: 'proxy', upstreams: null })).upstreams).toEqual([])
  })

  it('★ force_https 恒为 true（本页不做 HTTPS 开关，只下发 WAF）', () => {
    expect(siteBase(site()).force_https).toBe(true)
  })

  it('★ 多路由必须整表带上 routes（漏了后端 400 → 本页应用永不落库）', () => {
    const routes: Site['routes'] = [{ prefix: '/', kind: 'static', spa: true }]
    const b = siteBase(site({ kind: 'routed', routes }))
    expect(b.routes).toEqual(routes)
    expect(b.redirect_target).toBeUndefined()
  })

  it('★ 整站重定向必须带上 target / code（漏了后端 400）', () => {
    const b = siteBase(site({ kind: 'redirect', redirect_target: 'https://b.com', redirect_code: 302 }))
    expect(b.redirect_target).toBe('https://b.com')
    expect(b.redirect_code).toBe(302)
  })

  it('★ static 必须回传 spa（漏了后端缺省 false → SPA 回退被静默关掉）', () => {
    expect(siteBase(site({ kind: 'static', spa: true })).spa).toBe(true)
    expect(siteBase(site({ kind: 'static', spa: false })).spa).toBe(false)
  })

  it('与类型无关的字段不往无关类型里塞（避免误导后端）', () => {
    const b = siteBase(site({ kind: 'proxy', upstreams: ['127.0.0.1:3000'], spa: true }))
    expect(b.spa).toBeUndefined()
    expect(b.routes).toBeUndefined()
    expect(b.redirect_target).toBeUndefined()
  })

  it('name/domains/root/kind 原样透传', () => {
    const b = siteBase(site({ name: 'x.com', domains: ['x.com', 'www.x.com'], root: '/srv/x', kind: 'proxy' }))
    expect(b).toMatchObject({ name: 'x.com', domains: ['x.com', 'www.x.com'], root: '/srv/x', kind: 'proxy' })
  })
})

describe('draftWafSeg：草稿 → waf 段', () => {
  it('关闭时只发 enabled:false，不带其余字段', () => {
    expect(draftWafSeg(draft({ on: false, profile: 'strict', rate: 10, burst: 20 })))
      .toEqual({ enabled: false })
  })

  it('★ 不限速（rate=0）时不下发 burst，即使 burst 有值', () => {
    // 反例：不限速却带 burst 会被后端 400（那属于"配了但没生效"，后端刻意拒绝）。
    expect(draftWafSeg(draft({ rate: 0, burst: 20 }))).toEqual({
      enabled: true, profile: 'basic', rate_per_sec: 0, conn_max: 0, observe: false, uri_rate_rules: [], conn_idle_timeout: 0, method_allow: [],
    })
  })

  it('★ 限速且 burst>0 时下发 burst', () => {
    expect(draftWafSeg(draft({ rate: 50, burst: 100 }))).toEqual({
      enabled: true, profile: 'basic', rate_per_sec: 50, burst: 100, conn_max: 0, observe: false, uri_rate_rules: [], conn_idle_timeout: 0, method_allow: [],
    })
  })

  it('限速但 burst=0 时不发 burst（交后端按 rate×2 算）', () => {
    expect(draftWafSeg(draft({ rate: 50, burst: 0 }))).toEqual({
      enabled: true, profile: 'basic', rate_per_sec: 50, conn_max: 0, observe: false, uri_rate_rules: [], conn_idle_timeout: 0, method_allow: [],
    })
  })

  it('★ observe 必须恒下发，不能因"后端省略=保留"就省掉', () => {
    // 省略的后果不是数据被清空，而是本页的勾选框变成**只看不改的假控件**：
    // 用户勾上观察模式、点应用、界面回读仍是关的。这类"配置项假控制"比没做更糟。
    // draftWafSeg 的关闭分支只返回 { enabled:false }，TS 无法静态确定 observe 存在，
    // 故用 toMatchObject 断言键与值（同样精确，不会把断言放宽）
    expect(draftWafSeg(draft({ observe: true }))).toMatchObject({ observe: true })
    expect(draftWafSeg(draft({ observe: false }))).toMatchObject({ observe: false })
  })
})

describe('templateWafSeg：模板 → waf 段（套用即强制开启）', () => {
  it('恒为 enabled:true（套用就是"把该站设成模板值"），并带上全部细项', () => {
    expect(templateWafSeg(tpl({ waf_profile: 'strict', rate_per_sec: 10, burst: 20 }))).toEqual({
      enabled: true, profile: 'strict', rate_per_sec: 10, burst: 20, conn_max: 0, observe: false,
      uri_rate_rules: [], conn_idle_timeout: 0, method_allow: [],
    })
  })

  it('★ 不限速时不发 burst', () => {
    expect(templateWafSeg(tpl({ rate_per_sec: 0, burst: 30 }))).toEqual({
      enabled: true, profile: 'basic', rate_per_sec: 0, conn_max: 0, observe: false,
      uri_rate_rules: [], conn_idle_timeout: 0, method_allow: [],
    })
  })

  it('★ 051 细项随模板下发（路径限速 / 空闲超时 / 方法白名单）', () => {
    expect(templateWafSeg(tpl({
      conn_idle_timeout: 30,
      uri_rate_rules: [{ prefix: '/api', rate_per_sec: 5, burst: 10 }],
      method_allow: ['GET', 'POST'],
    }))).toMatchObject({
      uri_rate_rules: [{ prefix: '/api', rate_per_sec: 5, burst: 10 }],
      conn_idle_timeout: 30,
      method_allow: ['GET', 'POST'],
    })
  })

  it('★ 套用模板一律 observe:false（模板不携带观察模式）', () => {
    // 观察模式是"该站当下"的调试意图。若跟着模板走，一次套用就会把某次调试
    // 状态复制到所有站点，静默把它们全部降级成"只记不拦"。
    expect(templateWafSeg(tpl({})).observe).toBe(false)
  })
})

describe('formWafFromTemplate：模板 → 站点弹窗表单字段', () => {
  it('强制开启 WAF，档位/限速/并发/细项/IP 名单全部预填（IP 用展示口径）', () => {
    const f = formWafFromTemplate(tpl({
      waf_profile: 'strict', rate_per_sec: 10, burst: 20, conn_max: 30,
      conn_idle_timeout: 30,
      uri_rate_rules: [{ prefix: '/api', rate_per_sec: 5, burst: 10 }],
      method_allow: ['POST', 'GET'],
      ip_allow: ['1.2.3.4', '5.6.7.8'], ip_deny: ['9.9.9.9'],
    }))
    expect(f).toEqual({
      wafOn: true, wafProfile: 'strict', wafRate: 10, wafBurst: 20, wafConnMax: 30,
      wafObserve: false,
      wafConnIdle: 30,
      wafUriRules: [{ prefix: '/api', rate_per_sec: 5, burst: 10 }],
      wafMethods: ['GET', 'POST'],
      ipAllow: '1.2.3.4, 5.6.7.8', ipDeny: '9.9.9.9',
    })
  })

  it('★ 不限速模板丢弃 burst；观察模式按套用同口径置回 false', () => {
    const f = formWafFromTemplate(tpl({ rate_per_sec: 0, burst: 30 }))
    expect(f.wafRate).toBe(0)
    expect(f.wafBurst).toBe(0)
    expect(f.wafObserve).toBe(false)
  })
})

describe('applyBody / applyTemplateBody：两条路径共用 siteBase', () => {
  it('★ 逐站应用：IP 走提交口径（逗号拼接）', () => {
    const body = applyBody(site({ kind: 'proxy', upstreams: ['127.0.0.1:3000'] }),
      draft({ ipAllow: '1.2.3.4 5.6.7.8', ipDeny: '8.8.8.8, 9.9.9.9' }))
    expect(body.ip_allow).toBe('1.2.3.4,5.6.7.8')
    expect(body.ip_deny).toBe('8.8.8.8,9.9.9.9')
    // 模板路径会漏的正是这个字段：两条路径都出自 siteBase 才不会漏配
    expect(body.upstreams).toEqual(['127.0.0.1:3000'])
  })

  it('★ 模板套用同样带上 upstreams / fpm（不被漏配清空）', () => {
    const body = applyTemplateBody(site({ kind: 'php', fpm: 'unix:/run/php/php8.4-fpm.sock' }),
      tpl({ ip_allow: ['1.2.3.4'], ip_deny: [] }))
    expect(body.fpm).toBe('unix:/run/php/php8.4-fpm.sock')
    expect(body.ip_allow).toBe('1.2.3.4')
    expect(body.ip_deny).toBe('')
  })

  it('两条路径对同一站点给出的 base 完全一致', () => {
    const s = site({ kind: 'proxy', upstreams: ['127.0.0.1:3000'] })
    const a = applyBody(s, draft())
    const b = applyTemplateBody(s, tpl())
    expect(a.name).toBe(b.name)
    expect(a.root).toBe(b.root)
    expect(a.upstreams).toEqual(b.upstreams)
  })
})

describe('kindLabel', () => {
  it('三种已知类型', () => {
    expect(kindLabel('proxy')).toBe('反代')
    expect(kindLabel('php')).toBe('PHP')
    expect(kindLabel('static')).toBe('静态')
  })

  it('★ 未知类型按静态（不回退成空串让人以为取不到值）', () => {
    expect(kindLabel('routed')).toBe('静态')
    expect(kindLabel('')).toBe('静态')
  })
})

describe('applyBaseline / hasConflict：应用前的草稿冲突检测', () => {
  it('同一份现值不冲突（能正常应用）', () => {
    const s = site()
    expect(hasConflict(s, { ...s })).toBe(false)
  })

  it('★ 站点弹窗改过 WAF / IP 现值 → 判冲突，旧草稿不得覆盖', () => {
    const base = site()
    expect(hasConflict(base, site({ waf_enabled: true }))).toBe(true)
    expect(hasConflict(base, site({ waf_profile: 'strict' }))).toBe(true)
    expect(hasConflict(base, site({ waf_rate_per_sec: 20 }))).toBe(true)
    expect(hasConflict(base, site({ waf_burst: 40 }))).toBe(true)
    expect(hasConflict(base, site({ ip_allow: ['1.2.3.4'] }))).toBe(true)
    expect(hasConflict(base, site({ ip_deny: ['5.6.7.8'] }))).toBe(true)
  })

  it('★ 站点基础字段被改过也判冲突（旧 s 会把 domains / root / upstreams 覆盖回去）', () => {
    const base = site({ kind: 'proxy', upstreams: ['127.0.0.1:8080'] })
    expect(hasConflict(base, site({ kind: 'proxy', upstreams: ['127.0.0.1:9090'] }))).toBe(true)
    expect(hasConflict(base, site({ root: '/var/www/b' }))).toBe(true)
    expect(hasConflict(base, site({ domains: ['b.com'] }))).toBe(true)
  })

  it('★ apply 自身改写的字段不进基线（否则紧接着的第二次应用必被误拦）', () => {
    const base = site()
    const after = { ...base, enabled: false, conf_stale: true, last_applied_at: 1700000000 } as Site
    expect(hasConflict(base, after)).toBe(false)
  })

  it('★ 别处改了观察模式要判冲突（拿旧 s 去 apply 会把它覆盖回去）', () => {
    const base = site({ waf_observe: false })
    expect(hasConflict(base, site({ waf_observe: true }))).toBe(true)
  })

  it('★ kind 专属字段被别处改过也判冲突（旧 s 会把 spa / 路由 / 重定向覆盖回去）', () => {
    const routes: Site['routes'] = [{ prefix: '/', kind: 'static', spa: true }]
    expect(hasConflict(site({ kind: 'routed', routes }), site({ kind: 'routed', routes: [] }))).toBe(true)
    expect(hasConflict(
      site({ kind: 'redirect', redirect_target: 'https://a.com' }),
      site({ kind: 'redirect', redirect_target: 'https://b.com' }),
    )).toBe(true)
    expect(hasConflict(site({ kind: 'static', spa: true }), site({ kind: 'static', spa: false }))).toBe(true)
  })

  it('IP 名单只换顺序不算冲突（语义未变，不该逼用户刷新）', () => {
    const base = site({ ip_allow: ['1.2.3.4', '5.6.7.8'] })
    expect(hasConflict(base, site({ ip_allow: ['5.6.7.8', '1.2.3.4'] }))).toBe(false)
  })

  it('★ 站点已被删除（重拉不到）判冲突，不能拿旧 s 去 apply', () => {
    expect(hasConflict(site(), undefined)).toBe(true)
  })

  it('活性自检：基线确实取了字段快照，且非基线字段不会改变它', () => {
    expect(applyBaseline(site())).not.toBe(applyBaseline(site({ waf_enabled: true })))
    expect(applyBaseline(site())).toBe(applyBaseline(site({ enabled: false })))
  })
})

describe('connIdle：空闲连接超时（049）全链路', () => {
  it('toDraft 把 null/数值落成 0/原值', () => {
    expect(toDraft(site({ waf_conn_idle_timeout: null })).connIdle).toBe(0)
    expect(toDraft(site({ waf_conn_idle_timeout: 20 })).connIdle).toBe(20)
  })
  it('★ 0 与 null 等价（都不覆盖），不判脏也不判冲突', () => {
    const s = site({ waf_enabled: true, waf_conn_idle_timeout: null })
    expect(draftDirty(s, toDraft(s))).toBe(false)
    expect(hasConflict(s, site({ waf_enabled: true, waf_conn_idle_timeout: 0 }))).toBe(false)
  })
  it('★ 改了空闲超时必须判脏、进基线，且恒下发（0 也发，确保可清空）', () => {
    const s = site({ waf_enabled: true, waf_conn_idle_timeout: 20 })
    expect(draftDirty(s, draft({ connIdle: 0 }))).toBe(true)
    expect(draftDirty(s, draft({ connIdle: 20 }))).toBe(false)
    expect(hasConflict(s, site({ waf_enabled: true, waf_conn_idle_timeout: 0 }))).toBe(true)
    expect(draftWafSeg(draft({ connIdle: 0 }))).toMatchObject({ conn_idle_timeout: 0 })
    expect(draftWafSeg(draft({ connIdle: 20 }))).toMatchObject({ conn_idle_timeout: 20 })
  })
})

describe('methodAllow：方法白名单（050）全链路', () => {
  it('normalizeMethods：大小写 / 去重 / 固定顺序，非法值与空值被过滤', () => {
    expect(normalizeMethods(['post', 'get', ' GET ', 'OPTIONS'])).toEqual(['GET', 'POST', 'OPTIONS'])
    expect(normalizeMethods(null)).toEqual([])
    expect(normalizeMethods(['TRACE', 'GET; x'])).toEqual([])
    expect(WAF_METHODS).toEqual(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'])
  })
  it('★ 只换顺序不算改动；改了要判脏/判冲突；恒下发空数组确保可清空', () => {
    const s = site({ waf_enabled: true, waf_method_allow: ['GET', 'POST'] })
    expect(toDraft(s).methodAllow).toEqual(['GET', 'POST'])
    expect(draftDirty(s, draft({ methodAllow: ['POST', 'GET'] }))).toBe(false)
    expect(draftDirty(s, draft({ methodAllow: ['GET'] }))).toBe(true)
    expect(hasConflict(s, site({ waf_enabled: true, waf_method_allow: ['GET'] }))).toBe(true)
    expect(hasConflict(s, site({ waf_enabled: true, waf_method_allow: ['GET', 'POST'] }))).toBe(false)
    expect(draftWafSeg(draft({ methodAllow: [] }))).toMatchObject({ method_allow: [] })
    expect(draftWafSeg(draft({ methodAllow: ['GET', 'HEAD'] }))).toMatchObject({ method_allow: ['GET', 'HEAD'] })
  })
})
