// @vitest-environment jsdom
/**
 * WAF 页「按路径限速」的真挂载行为测试。
 *
 * 判据不是模板源码字符串，而是真挂载后：
 * ① 站点行有「路径」入口按钮；② 点开弹窗能增删规则并即时校验；
 * ③ 保存草稿后「应用」按钮亮起；④ 点「应用」下发的 waf.uri_rate_rules
 *    与所填一致（含清空时的空数组，不能省掉）。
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
    waf_conn_max: 0, waf_observe: false, waf_uri_rate_rules: [], waf_method_allow: [],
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

async function mountWaf(opts: { site?: Site; applyRoute?: FakeRoute } = {}) {
  const current = opts.site ?? makeSite()
  const routes: Record<string, FakeRoute> = {
    [API.sites.list()]: () => [current],
    [API.waf.templates.list()]: [],
    [API.waf.events.list()]: [],
    [API.waf.alert.get()]: { enabled: false, threshold: 10, window_min: 5 },
    [API.sites.apply()]: opts.applyRoute ?? {},
  }
  m = await mountView({
    component: WafView,
    routes,
    caps: capsAllOk({ [CAP.WEBSERVER_MANAGE]: { supported: true, backend: 'nginx' } }),
    perms: ['site.view', 'site.manage', 'waf.view', 'waf.manage'],
  })
  return m
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === text)
}

describe('WafView · 按路径限速真挂载行为', () => {
  it('站点行有「路径 +」入口，点开弹窗可添加规则并保存为草稿', async () => {
    const m = await mountWaf()
    const pathBtn = buttonByText(m.host, '路径 +')
    expect(pathBtn, '限速格下应有路径限速入口按钮').toBeTruthy()

    pathBtn!.click()
    await m.flush()
    // 弹窗 teleport 到 body，不在 m.host 内
    const addBtn = buttonByText(document.body, '添加规则')
    expect(addBtn, '点开路径限速应出现添加规则按钮').toBeTruthy()

    addBtn!.click()
    await m.flush()
    const prefixInput = document.body.querySelector<HTMLInputElement>('input[aria-label="第 1 条路径前缀"]')
    const rateInput = document.body.querySelector<HTMLInputElement>('input[aria-label="第 1 条路径限速"]')
    expect(prefixInput).toBeTruthy()
    expect(rateInput).toBeTruthy()
    prefixInput!.value = '/api'
    prefixInput!.dispatchEvent(new Event('input', { bubbles: true }))
    rateInput!.value = '5'
    rateInput!.dispatchEvent(new Event('input', { bubbles: true }))
    await m.flush()

    const saveBtn = buttonByText(document.body, '保存草稿')
    expect(saveBtn).toBeTruthy()
    saveBtn!.click()
    await m.flush()

    // 保存草稿后按钮显示条数，且站点行「应用」按钮由灰变亮
    // 86ff298 起入口与限速框同行，按钮文本只留「路径」（条数在悬浮提示与弹窗里）
    expect(buttonByText(m.host, '路径'), '已有规则仍应保留入口').toBeTruthy()
    const applyBtn = buttonByText(m.host, '应用')
    expect(applyBtn).toBeTruthy()
    expect(applyBtn!.disabled, '有未应用路径规则时「应用」应可点').toBe(false)

    applyBtn!.click()
    await m.flush()
    const body = m.fake.lastBody(API.sites.apply(), 'POST') as { waf?: { uri_rate_rules?: unknown } }
    expect(body?.waf?.uri_rate_rules).toEqual([{ prefix: '/api', rate_per_sec: 5, burst: 0 }])
  })

  it('★ 清空已有路径规则时下发空数组 uri_rate_rules（不能省掉导致清空失效）', async () => {
    const rule = { prefix: '/api', rate_per_sec: 5, burst: 10 }
    const m = await mountWaf({ site: makeSite({ waf_uri_rate_rules: [rule] }) })
    const pathBtn = buttonByText(m.host, '路径')
    expect(pathBtn, '已有规则应保留入口').toBeTruthy()

    pathBtn!.click()
    await m.flush()
    const delBtn = buttonByText(document.body, '删')
    expect(delBtn).toBeTruthy()
    delBtn!.click()
    await m.flush()
    buttonByText(document.body, '保存草稿')!.click()
    await m.flush()

    expect(buttonByText(m.host, '路径 +'), '清空后应回到「路径 +」').toBeTruthy()
    const applyBtn = buttonByText(m.host, '应用')
    expect(applyBtn!.disabled).toBe(false)
    applyBtn!.click()
    await m.flush()
    const body = m.fake.lastBody(API.sites.apply(), 'POST') as { waf?: { uri_rate_rules?: unknown } }
    expect(body?.waf?.uri_rate_rules).toEqual([])
  })

  it('弹窗即时校验：非法路径前缀不给保存', async () => {
    const m = await mountWaf()
    buttonByText(m.host, '路径 +')!.click()
    await m.flush()
    buttonByText(document.body, '添加规则')!.click()
    await m.flush()
    const prefixInput = document.body.querySelector<HTMLInputElement>('input[aria-label="第 1 条路径前缀"]')!
    prefixInput.value = 'api'
    prefixInput.dispatchEvent(new Event('input', { bubbles: true }))
    await m.flush()
    buttonByText(document.body, '保存草稿')!.click()
    await m.flush()
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('必须以 / 开头')
    // 弹窗仍开着（未保存）
    expect(buttonByText(document.body, '保存草稿')).toBeTruthy()
  })
})
