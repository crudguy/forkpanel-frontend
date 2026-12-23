// @vitest-environment jsdom
/**
 * WAF 页「空闲连接超时」（第一波⑤，049）的真挂载行为测试。
 *
 * 判据是真挂载后的 DOM 与下发体，不靠模板源码字符串：
 * ① 站点行有「超时 +」入口；② 点开弹窗填秒数保存为草稿；
 * ③ 点「应用」下发 waf.conn_idle_timeout；④ 清空时恒下发 0（不能省掉）；
 * ⑤ 越界值不给保存；⑥ caddy 下不显示入口。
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

function makeSite(over: Partial<Site> = {}): Site {
  return {
    id: 7, name: 'demo-site', domains: ['demo.example.com'], root: '/www/demo',
    kind: 'static', enabled: true, deployed: true, tls: false,
    waf_enabled: true, waf_profile: 'basic', waf_rate_per_sec: 0, waf_burst: 0,
    waf_conn_max: 0, waf_observe: false, waf_uri_rate_rules: [], waf_conn_idle_timeout: null, waf_method_allow: [],
    upstreams: null, fpm: null, spa: false, redirect_target: null, redirect_code: null,
    routes: [], manual_conf: false, conf_stale: false, custom_conf: null,
    www_redirect: 'off', tls_profile: 'modern', tls_min: 'TLSv1.2',
    hsts: false, hsts_max_age: 0, hsts_include_sub: false, hsts_preload: false,
    rewrite_preset: 'none', rewrite_custom: null, conf_external: false,
    ip_allow: null, ip_deny: null, auth_basic: false, auth_user: null,
    lb_policy: '', proxy_connect_timeout: 60, proxy_send_timeout: 60,
    proxy_read_timeout: 60, log_access: false, log_error: false,
    log_error_level: 'error', remark: '', last_applied_at: 1,
    ...over,
  } as Site
}

async function mountWaf(opts: { site?: Site; backend?: string } = {}) {
  const current = opts.site ?? makeSite()
  const routes: Record<string, FakeRoute> = {
    [API.sites.list()]: () => [current],
    [API.waf.templates.list()]: [],
    [API.waf.events.list()]: [],
    [API.waf.alert.get()]: { enabled: false, threshold: 10, window_min: 5 },
    [API.sites.apply()]: {},
  }
  m = await mountView({
    component: WafView,
    routes,
    caps: capsAllOk({ [CAP.WEBSERVER_MANAGE]: { supported: true, backend: opts.backend ?? 'nginx' } }),
    perms: ['site.view', 'site.manage', 'waf.view', 'waf.manage'],
  })
  return m
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === text)
}

describe('WafView · 空闲连接超时真挂载行为', () => {
  it('站点行有「超时 +」入口，点开弹窗填秒数保存并随「应用」下发', async () => {
    const m = await mountWaf()
    const idleBtn = buttonByText(m.host, '超时 +')
    expect(idleBtn, '连接数格下应有空闲超时入口按钮').toBeTruthy()

    idleBtn!.click()
    await m.flush()
    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="空闲连接超时秒数"]')
    expect(input, '弹窗应有空闲超时输入框').toBeTruthy()
    input!.value = '20'
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    await m.flush()
    buttonByText(document.body, '保存草稿')!.click()
    await m.flush()

    // 86ff298 起入口与连接数框同行，按钮文本只留「超时」（秒数在悬浮提示与弹窗里）
    expect(buttonByText(m.host, '超时'), '已有超时应保留入口').toBeTruthy()
    const applyBtn = buttonByText(m.host, '应用')!
    expect(applyBtn.disabled).toBe(false)
    applyBtn.click()
    await m.flush()
    const body = m.fake.lastBody(API.sites.apply(), 'POST') as { waf?: { conn_idle_timeout?: unknown } }
    expect(body?.waf?.conn_idle_timeout).toBe(20)
  })

  it('★ 清空已有空闲超时时恒下发 conn_idle_timeout: 0（不能省掉导致清空失效）', async () => {
    const m = await mountWaf({ site: makeSite({ waf_conn_idle_timeout: 20 }) })
    const idleBtn = buttonByText(m.host, '超时')
    expect(idleBtn, '已有超时应保留入口').toBeTruthy()

    idleBtn!.click()
    await m.flush()
    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="空闲连接超时秒数"]')!
    input.value = '0'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await m.flush()
    buttonByText(document.body, '保存草稿')!.click()
    await m.flush()

    expect(buttonByText(m.host, '超时 +'), '清空后应回到「超时 +」').toBeTruthy()
    const applyBtn = buttonByText(m.host, '应用')!
    expect(applyBtn.disabled).toBe(false)
    applyBtn.click()
    await m.flush()
    const body = m.fake.lastBody(API.sites.apply(), 'POST') as { waf?: { conn_idle_timeout?: unknown } }
    expect(body?.waf?.conn_idle_timeout).toBe(0)
  })

  it('弹窗即时校验：超过 300 秒不给保存', async () => {
    const m = await mountWaf()
    buttonByText(m.host, '超时 +')!.click()
    await m.flush()
    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="空闲连接超时秒数"]')!
    input.value = '301'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await m.flush()
    buttonByText(document.body, '保存草稿')!.click()
    await m.flush()
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('0 ~ 300')
    expect(buttonByText(document.body, '保存草稿'), '弹窗仍开着，未保存').toBeTruthy()
  })

  it('caddy 后端不显示「超时」入口（站点级空闲超时不支持）', async () => {
    const m = await mountWaf({ backend: 'caddy' })
    expect(buttonByText(m.host, '超时 +'), 'caddy 下不应显示空闲超时入口').toBeFalsy()
  })
})
