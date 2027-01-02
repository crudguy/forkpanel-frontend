// @vitest-environment jsdom
/**
 * WAF 页「策略模板」细粒度（051）真挂载行为测试。
 *
 * 判据是真挂载后的 DOM 与下发体，不靠源码字符串：
 * ① 新建模板弹窗里能配置站点行同款细项（空闲超时 / 方法白名单 / 路径限速）；
 * ② 保存时这些字段随模板整份提交（PATCH/新建都是全量语义，漏一个就静默丢配置）。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { CAP, type Site } from '@/api/types'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import type { FakeRoute } from '@/test/apiFake'
import WafView from '@/views/WafView.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

function makeSite(): Site {
  return {
    id: 7, name: 'demo-site', domains: ['demo.example.com'], root: '/www/demo',
    kind: 'static', enabled: true, deployed: true, tls: false,
    waf_enabled: true, waf_profile: 'basic', waf_rate_per_sec: 0, waf_burst: 0,
    waf_conn_max: 0, waf_observe: false, waf_uri_rate_rules: [], waf_conn_idle_timeout: null,
    waf_method_allow: [],
    upstreams: null, fpm: null, spa: false, redirect_target: null, redirect_code: null,
    routes: [], manual_conf: false, conf_stale: false, custom_conf: null,
    www_redirect: 'off', tls_profile: 'modern', tls_min: 'TLSv1.2',
    hsts: false, hsts_max_age: 0, hsts_include_sub: false, hsts_preload: false,
    rewrite_preset: 'none', rewrite_custom: null, conf_external: false,
    ip_allow: null, ip_deny: null, auth_basic: false, auth_user: null,
    lb_policy: '', proxy_connect_timeout: 60, proxy_send_timeout: 60,
    proxy_read_timeout: 60, log_access: false, log_error: false,
    log_error_level: 'error', remark: '', last_applied_at: 1,
  } as Site
}

async function mountWaf() {
  const routes: Record<string, FakeRoute> = {
    [API.sites.list()]: () => [makeSite()],
    [API.waf.templates.list()]: [],
    [API.waf.templates.create()]: () => ({}),
    [API.waf.events.list()]: [],
    [API.waf.alert.get()]: { enabled: false, threshold: 10, window_min: 5 },
    [API.sites.apply()]: {},
  }
  m = await mountView({
    component: WafView,
    routes,
    caps: capsAllOk({ [CAP.WEBSERVER_MANAGE]: { supported: true, backend: 'nginx' } }),
    perms: ['site.view', 'site.manage', 'waf.view', 'waf.manage'],
  })
  return m
}

function buttonByText(host: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === text)
}
function inputByAria(host: ParentNode, label: string): HTMLInputElement {
  return host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
}

describe('WafView · 策略模板细粒度（051）', () => {
  it('模板弹窗收录空闲超时 / 方法白名单 / 路径限速，保存时整份提交', async () => {
    const m = await mountWaf()
    buttonByText(m.host, '新建模板')!.click()
    await m.flush()
    const box = document.body.querySelector<HTMLElement>('.modal.wide')!
    expect(box, '应打开新建模板弹窗').toBeTruthy()

    // 站点行同款的三个细项入口都在弹窗里
    expect(inputByAria(box, '空闲连接超时秒数'), '空闲超时').toBeTruthy()
    expect(inputByAria(box, '允许 POST 方法'), '方法白名单').toBeTruthy()
    expect([...box.querySelectorAll('button')].some(b => b.textContent?.includes('添加路径规则')), '路径限速')
      .toBe(true)

    // 名称 + 三个细项都填上
    const name = box.querySelector<HTMLInputElement>('input[placeholder="如：博客基础防护"]')!
    name.value = '细则模板'
    name.dispatchEvent(new Event('input'))
    const idle = inputByAria(box, '空闲连接超时秒数')
    idle.value = '30'
    idle.dispatchEvent(new Event('input'))
    inputByAria(box, '允许 POST 方法').click()
    ;[...box.querySelectorAll('button')].find(b => b.textContent?.includes('添加路径规则'))!.click()
    await m.flush()
    const prefix = inputByAria(box, '第 1 条路径前缀')
    prefix.value = '/api'
    prefix.dispatchEvent(new Event('input'))
    const rate = inputByAria(box, '第 1 条路径限速')
    rate.value = '5'
    rate.dispatchEvent(new Event('input'))
    await m.flush()

    buttonByText(box, '保存')!.click()
    await m.flush()

    const body = m.fake.lastBody(API.waf.templates.create(), 'POST') as {
      conn_idle_timeout?: number
      method_allow?: string[]
      uri_rate_rules?: unknown
    }
    expect(body.conn_idle_timeout, '空闲超时应随模板提交').toBe(30)
    expect(body.method_allow, '方法白名单应随模板提交').toEqual(['POST'])
    expect(body.uri_rate_rules, '路径限速应随模板提交').toEqual([
      { prefix: '/api', rate_per_sec: 5, burst: 0 },
    ])
  })
})
