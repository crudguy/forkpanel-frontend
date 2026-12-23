// @vitest-environment jsdom
/**
 * WAF 页「方法白名单」（第一波⑦，050）的真挂载行为测试。
 *
 * 判据是真挂载后的 DOM 与下发体，不靠模板源码字符串：
 * ① 站点行档位格下有「方法」入口；② 点开弹窗勾选方法保存为草稿；
 * ③ 点「应用」下发 waf.method_allow；④ 清空时恒下发空数组（不能省掉）；
 * ⑤ 基础档也能配置（不因档位 basic 而隐藏）；⑥ caddy 下同样可用。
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

describe('WafView · 方法白名单真挂载行为', () => {
  it('基础档站点行有「方法 +」入口，勾选方法保存草稿并随「应用」下发', async () => {
    const m = await mountWaf()
    const btn = buttonByText(m.host, '方法 +')
    expect(btn, '基础档也应显示方法白名单入口').toBeTruthy()

    btn!.click()
    await m.flush()
    const getBox = document.body.querySelector<HTMLInputElement>('input[aria-label="允许 GET 方法"]')
    const headBox = document.body.querySelector<HTMLInputElement>('input[aria-label="允许 HEAD 方法"]')
    expect(getBox, '弹窗应有 GET 复选').toBeTruthy()
    expect(headBox, '弹窗应有 HEAD 复选').toBeTruthy()
    getBox!.click()
    await m.flush()
    headBox!.click()
    await m.flush()
    buttonByText(document.body, '保存草稿')!.click()
    await m.flush()

    // 86ff298 起入口与档位下拉同行，按钮文本只留「方法」（条数在悬浮提示与弹窗里）
    expect(buttonByText(m.host, '方法'), '应有方法白名单入口').toBeTruthy()
    const applyBtn = buttonByText(m.host, '应用')!
    expect(applyBtn.disabled).toBe(false)
    applyBtn.click()
    await m.flush()
    const body = m.fake.lastBody(API.sites.apply(), 'POST') as { waf?: { method_allow?: unknown } }
    expect(body?.waf?.method_allow).toEqual(['GET', 'HEAD'])
  })

  it('★ 清空已有方法白名单时恒下发空数组 method_allow（不能省掉导致清空失效）', async () => {
    const m = await mountWaf({ site: makeSite({ waf_method_allow: ['GET', 'POST'] }) })
    const btn = buttonByText(m.host, '方法')
    expect(btn, '已有白名单应回显数量').toBeTruthy()

    btn!.click()
    await m.flush()
    const getBox = document.body.querySelector<HTMLInputElement>('input[aria-label="允许 GET 方法"]')!
    const postBox = document.body.querySelector<HTMLInputElement>('input[aria-label="允许 POST 方法"]')!
    expect(getBox.checked, '已有方法应回显为勾选').toBe(true)
    expect(postBox.checked).toBe(true)
    getBox.click()
    await m.flush()
    postBox.click()
    await m.flush()
    expect(document.body.textContent, '全不选应提示将回到档位默认').toContain('未选择任何方法')
    buttonByText(document.body, '保存草稿')!.click()
    await m.flush()

    expect(buttonByText(m.host, '方法 +'), '清空后应回到「方法 +」').toBeTruthy()
    const applyBtn = buttonByText(m.host, '应用')!
    expect(applyBtn.disabled).toBe(false)
    applyBtn.click()
    await m.flush()
    const body = m.fake.lastBody(API.sites.apply(), 'POST') as { waf?: { method_allow?: unknown } }
    expect(body?.waf?.method_allow).toEqual([])
  })

  it('caddy 后端同样显示方法白名单入口（not method 原生支持）', async () => {
    const m = await mountWaf({ backend: 'caddy' })
    expect(buttonByText(m.host, '方法 +'), 'caddy 下方法白名单同样可用').toBeTruthy()
  })
})
