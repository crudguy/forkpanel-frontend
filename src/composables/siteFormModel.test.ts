import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  APP_TEMPLATES,
  applyBody,
  confSpecNow,
  emptyForm,
  fieldMsg,
  formFromSite,
  rowToRoute,
  wafPayload,
  type SiteForm,
} from './siteFormModel'

/**
 * 站点表单 → apply 载荷的行为约定。
 *
 * 这组用例是 `SitesView.vue` 拆分的**安全网**：`SitesView` 里那些与后端严格对齐的
 * 语义此前只有注释写着（注释 drift 了没人知道），搬进 `siteFormModel` 后有了可执行
 * 的定义。每一条都对应后端 `panel-api/routes/sites.rs` 的一条真实约束。
 */
function form(): SiteForm {
  const f = emptyForm()
  f.name = 'demo'
  f.domains = 'demo.com'
  return f
}

describe('emptyForm', () => {
  it('新建默认给一条 / static 兜底路由（缺兜底会被后端拒）', () => {
    const routes = emptyForm().routes
    expect(routes).toHaveLength(1)
    expect(routes[0].prefix).toBe('/')
    expect(routes[0].kind).toBe('static')
  })

  it('每次调用返回全新对象——上一轮的手提内容不会串到下一次新建', () => {
    const a = emptyForm()
    a.upstreams = 'http://10.0.0.5:9000'
    expect(emptyForm().upstreams).toBe('')
    expect(emptyForm().routes[0]).not.toBe(a.routes[0])
  })
})

describe('rowToRoute', () => {
  it('proxy：逗号/空格分隔的上游切成数组，前缀只 trim', () => {
    const r = { prefix: '  /api  ', kind: 'proxy' as const, upstreams: 'http://a:1, http://b:2', spa: false, fpm: '', frontController: '', root: '' }
    expect(rowToRoute(r)).toEqual({ prefix: '/api', kind: 'proxy', upstreams: ['http://a:1', 'http://b:2'] })
  })

  it('末尾斜杠刻意不归一化——去重/去尾斜是后端写入侧的职责（openEdit 的回填已是归一化结果）', () => {
    const r = { prefix: '/api/', kind: 'proxy' as const, upstreams: 'http://a:1', spa: false, fpm: '', frontController: '', root: '' }
    expect(rowToRoute(r).prefix).toBe('/api/')
  })

  it('static：根目录留空时不下发 root（由后端继承站点根）', () => {
    const base = { prefix: '/', kind: 'static' as const, upstreams: '', spa: true, fpm: '', frontController: '', root: '' }
    expect(rowToRoute(base)).toEqual({ prefix: '/', kind: 'static', spa: true, root: undefined })
    expect(rowToRoute({ ...base, root: '/srv/x' })).toEqual({ prefix: '/', kind: 'static', spa: true, root: '/srv/x' })
  })
})

describe('wafPayload（后端四条对齐语义）', () => {
  it('未启用 → 只带 enabled:false', () => {
    const f = form()
    f.wafOn = false
    expect(wafPayload(f)).toEqual({ enabled: false })
  })

  it('rate 0 = 不限速；不限速时不带 burst（带了会被后端 400）', () => {
    const f = form()
    f.wafOn = true
    f.wafRate = 0
    f.wafBurst = 30
    const p = wafPayload(f)
    expect(p.rate_per_sec).toBe(0)
    expect(p.burst, '不限速却带 burst 属静默失败，后端刻意拒绝').toBeUndefined()
  })

  it('限速且给了 burst 才下发 burst；burst 为 0 则让后端按 rate×2 算', () => {
    const f = form()
    f.wafOn = true
    f.wafRate = 10
    expect(wafPayload(f).burst).toBeUndefined()
    f.wafBurst = 20
    expect(wafPayload(f).burst).toBe(20)
  })

  it('细项恒下发（051）：空数组 / 0 也发，否则清不掉站点旧规则', () => {
    const f = form()
    f.wafOn = true
    const empty = wafPayload(f)
    expect(empty.conn_idle_timeout).toBe(0)
    expect(empty.uri_rate_rules).toEqual([])
    expect(empty.method_allow).toEqual([])

    f.wafConnIdle = 30
    f.wafUriRules = [{ prefix: '/api', rate_per_sec: 5, burst: 10 }]
    f.wafMethods = ['post', 'GET']
    const p = wafPayload(f)
    expect(p.conn_idle_timeout).toBe(30)
    expect(p.uri_rate_rules).toEqual([{ prefix: '/api', rate_per_sec: 5, burst: 10 }])
    expect(p.method_allow, '方法名按固定顺序规范化').toEqual(['GET', 'POST'])
  })
})

describe('applyBody', () => {
  it('root 留空时回落站点名（后端约定：不填就用 name）', () => {
    const f = form()
    expect(applyBody(f, { name: 'demo', domains: ['demo.com'], includeCustomConf: false }).root).toBe('demo')
    f.root = '  /srv/demo  '
    expect(applyBody(f, { name: 'demo', domains: ['demo.com'], includeCustomConf: false }).root).toBe('/srv/demo')
  })

  it('spa 回退只对 static 生效——其余类型强制 false，不误入反代/重定向', () => {
    const f = form()
    f.spa = true
    expect(applyBody(f, { name: 'demo', domains: [], includeCustomConf: false }).spa).toBe(true)
    f.kind = 'proxy'
    expect(applyBody(f, { name: 'demo', domains: [], includeCustomConf: false }).spa).toBe(false)
  })

  it('非 owner 不带 custom_conf（缺省=保留库中现值，传空串才会误清）', () => {
    const f = form()
    f.customConf = '# 手写片段'
    expect(applyBody(f, { name: 'demo', domains: [], includeCustomConf: true })).toHaveProperty('custom_conf', '# 手写片段')
    expect(applyBody(f, { name: 'demo', domains: [], includeCustomConf: false })).not.toHaveProperty('custom_conf')
  })

  it('regen_conf 仅在 regenerate 时出现（手动维护站点覆盖手写配置的开关）', () => {
    const f = form()
    expect(applyBody(f, { name: 'demo', domains: [], includeCustomConf: false })).not.toHaveProperty('regen_conf')
    expect(applyBody(f, { name: 'demo', domains: [], includeCustomConf: false, regenerate: true })).toHaveProperty('regen_conf', true)
  })

  it('IP 名单归一成逗号串；auth_pass 仅在本次填了才出现（未填=保留现有 htpasswd）', () => {
    const f = form()
    f.ipAllow = '192.168.1.1, 10.0.0.0/8'
    f.authBasic = true
    f.authUser = 'alice'
    const noPass = applyBody(f, { name: 'demo', domains: [], includeCustomConf: false })
    expect(noPass.ip_allow).toBe('192.168.1.1,10.0.0.0/8')
    expect(noPass).toHaveProperty('auth_user', 'alice')
    expect(noPass, '口令留空时不提交，避免误清现有口令').not.toHaveProperty('auth_pass')
    f.authPass = 's3cret'
    expect(applyBody(f, { name: 'demo', domains: [], includeCustomConf: false })).toHaveProperty('auth_pass', 's3cret')
  })

  it('waf 段由 wafPayload 负责（本函数不承担它的语义）', () => {
    const f = form()
    expect(applyBody(f, { name: 'demo', domains: [], includeCustomConf: false }).waf).toEqual({ enabled: false })
  })
})

describe('confSpecNow（「哪些字段影响配置」的指纹）', () => {
  it('同内容同指纹', () => expect(confSpecNow(form())).toBe(confSpecNow(form())))

  it.each([['kind'], ['wafRate'], ['customConf'], ['hsts'], ['tlsMin']])(
    '改了 %s 会变指纹（这些都会改变 render 输出）',
    (field) => {
      const a = form()
      const b = form()
      ;(b as unknown as Record<string, unknown>)[field] = '__changed__'
      expect(confSpecNow(b)).not.toBe(confSpecNow(a))
    },
  )

  // 021 的 11 个字段逐个钉住：漏任何一个，手动维护站点只改它时都不会弹
  // 「未同步」二选一，磁盘上的 nginx 配置保持旧值（访问控制字段即"假生效"）。
  it.each([
    ['ipAllow', '10.0.0.1'],
    ['ipDeny', '10.0.0.2'],
    ['authBasic', true],
    ['authUser', 'alice'],
    ['lbPolicy', 'ip_hash'],
    ['proxyConnectTimeout', 61],
    ['proxySendTimeout', 62],
    ['proxyReadTimeout', 63],
    ['logAccess', true],
    ['logError', true],
    ['logErrorLevel', 'warn'],
    // 051：模板带下来的 WAF 细项同样改变 render 输出，漏一个就静默不更新
    ['wafConnIdle', 30],
    ['wafUriRules', [{ prefix: '/api', rate_per_sec: 5, burst: 0 }]],
    ['wafMethods', ['GET']],
  ])('改 021 字段 %s 会变指纹（否则手动站点的磁盘配置不会更新）', (field, value) => {
    const a = form()
    const b = form()
    ;(b as unknown as Record<string, unknown>)[field] = value
    expect(confSpecNow(b)).not.toBe(confSpecNow(a))
  })

  it('改 remark 不变指纹——备注是大表单之外的便签，不该触发「未同步」二选一', () => {
    const a = form()
    const b = form()
    b.remark = '同事也能看懂的一句话'
    expect(confSpecNow(b)).toBe(confSpecNow(a))
  })
})

describe('fieldMsg', () => {
  it('后端 reason 已是中文则原样透出（更具体）', () =>
    expect(fieldMsg('兜底文案', '域名不能包含空格')).toBe('域名不能包含空格'))

  it('英文/空 reason 回落到前端中文兜底', () => {
    expect(fieldMsg('兜底文案', 'invalid domain')).toBe('兜底文案')
    expect(fieldMsg('兜底文案', '')).toBe('兜底文案')
  })
})

describe('APP_TEMPLATES', () => {
  it('key 唯一（模板 chip 的选中态按 key 判定，重复会互相抢高亮）', () => {
    const keys = APP_TEMPLATES.map((t) => t.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('端口唯一：反推模板选中态靠端口完全匹配，撞端口会点错 chip', () => {
    const ports = APP_TEMPLATES.map((t) => t.port)
    expect(new Set(ports).size).toBe(ports.length)
  })
})

describe('formFromSite（编辑弹窗预填，漏回填=保存时清空库中真实值）', () => {
  const site = (over: Partial<import('@/api/types').Site> = {}): import('@/api/types').Site => ({
    id: 1, name: 'demo', domains: ['demo.com'], root: '/srv/demo',
    kind: 'proxy', enabled: true, deployed: true, tls: false,
    waf_enabled: true, waf_profile: 'strict', waf_rate_per_sec: 20, waf_burst: 40,
    waf_conn_max: 8, waf_observe: true, waf_uri_rate_rules: [], waf_conn_idle_timeout: null, waf_method_allow: [],
    upstreams: ['http://10.0.0.5:9000', 'http://10.0.0.6:9000'], fpm: null,
    spa: false, redirect_target: null, redirect_code: null, routes: [],
    manual_conf: false, conf_stale: false, custom_conf: null,
    www_redirect: 'to_www', tls_profile: 'strict', tls_min: 'TLSv1.3',
    hsts: true, hsts_max_age: 600, hsts_include_sub: true, hsts_preload: true,
    rewrite_preset: 'none', rewrite_custom: null, conf_external: false,
    ip_allow: ['10.0.0.0/8'], ip_deny: null, auth_basic: true, auth_user: 'ops',
    lb_policy: 'ip_hash', proxy_connect_timeout: 5, proxy_send_timeout: 6,
    proxy_read_timeout: 7, log_access: true, log_error: true, log_error_level: 'warn',
    remark: '备注', last_applied_at: 123,
    ...over,
  })

  it('反代站：后端列表/类型/WAF/访问控制全部回填，口令恒为空', () => {
    const f = formFromSite(site())
    expect(f.kind).toBe('proxy')
    expect(f.domains).toBe('demo.com')
    expect(f.upstreams).toBe('http://10.0.0.5:9000, http://10.0.0.6:9000')
    expect(f.wafOn).toBe(true)
    expect(f.wafProfile).toBe('strict')
    expect(f.wafRate).toBe(20)
    expect(f.wafBurst).toBe(40)
    expect(f.wafConnMax).toBe(8)
    expect(f.wafObserve).toBe(true)
    // 051 细项同样回填：漏回填会在保存时把库里的路径/方法规则清空
    expect(f.wafConnIdle).toBe(0)
    expect(f.wafUriRules).toEqual([])
    expect(f.wafMethods).toEqual([])
    expect(f.ipAllow).toBe('10.0.0.0/8')
    expect(f.authBasic).toBe(true)
    expect(f.authUser).toBe('ops')
    expect(f.authPass).toBe('')
    expect(f.wwwRedirect).toBe('to_www')
    expect(f.tlsMin).toBe('TLSv1.3')
    expect(f.remark).toBe('备注')
  })

  it('多路由站：routes 逐字段映射，非 routed 时给一条 / static 兜底', () => {
    const routed = formFromSite(site({
      kind: 'routed',
      routes: [{
        prefix: '/api', kind: 'php', upstreams: ['http://127.0.0.1:9000'],
        fpm: 'unix:/run/php.sock', front_controller: '/public/index.php',
      }],
    }))
    expect(routed.routes).toHaveLength(1)
    expect(routed.routes[0]).toMatchObject({
      prefix: '/api', kind: 'php', upstreams: 'http://127.0.0.1:9000',
      fpm: 'unix:/run/php.sock', frontController: '/public/index.php',
    })
    const plain = formFromSite(site({ kind: 'proxy', routes: [] }))
    expect(plain.routes).toHaveLength(1)
    expect(plain.routes[0]).toMatchObject({ prefix: '/', kind: 'static' })
  })

  it('缺失/未知字段回落默认值，未知 kind 不把站点改写成其它类型', () => {
    const f = formFromSite(site({
      kind: 'weird', waf_profile: null, waf_rate_per_sec: null, waf_burst: null,
      waf_conn_max: null, upstreams: null, spa: true, redirect_target: null,
      custom_conf: null, www_redirect: '', tls_profile: '', tls_min: '',
      ip_allow: null, ip_deny: null, auth_user: null, remark: '',
    }))
    expect(f.kind).toBe('static')
    expect(f.wafProfile).toBe('basic')
    expect(f.wafRate).toBe(0)
    expect(f.wafBurst).toBe(0)
    expect(f.wafConnMax).toBe(0)
    expect(f.upstreams).toBe('')
    expect(f.wwwRedirect).toBe('off')
    expect(f.tlsProfile).toBe('modern')
    expect(f.tlsMin).toBe('TLSv1.2')
    expect(f.ipAllow).toBe('')
    expect(f.authUser).toBe('')
    expect(f.customConf).toBe('')
  })

  it('spa 只在 static 类型回填（proxy 站残留 true 不能带进表单）', () => {
    expect(formFromSite(site({ kind: 'proxy', spa: true })).spa).toBe(false)
    expect(formFromSite(site({ kind: 'static', spa: true })).spa).toBe(true)
  })
})

describe('SiteFormDialog 接线', () => {
  const SRC = readFileSync(new URL('../components/SiteFormDialog.vue', import.meta.url), 'utf8')

  it('编辑预填走 formFromSite，字段映射不再回流到视图', () => {
    expect(SRC).toContain('formFromSite(s)')
    // 反向：某个字段的映射若又写回视图，说明出现了第二份实现（两边迟早漂移）
    expect(SRC).not.toMatch(/s\.waf_rate_per_sec/)
  })
})
