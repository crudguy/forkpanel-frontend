// @vitest-environment jsdom
/**
 * 站点行级停止 / 启动的真挂载行为测试。
 *
 * 判据不是按钮文案，而是：① 真点后 PATCH 的 body 是否只带 enabled；
 * ② 站点定义是否仍在列表里（停止 ≠ 删除）；③ 状态翻转后按钮是否跟着换语义。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { CAP, type Site } from '@/api/types'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import type { FakeRoute } from '@/test/apiFake'
import SitesView from '@/views/SitesView.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

function makeSite(enabled: boolean): Site {
  return {
    id: 7, name: 'demo-site', domains: ['demo.example.com'], root: '/www/demo',
    kind: 'static', enabled, deployed: enabled, tls: false,
    waf_enabled: false, waf_profile: null, waf_rate_per_sec: null, waf_burst: null,
    waf_conn_max: null, waf_observe: false, waf_uri_rate_rules: [], waf_conn_idle_timeout: null, waf_method_allow: [], upstreams: null, fpm: null, spa: false,
    redirect_target: null, redirect_code: null, routes: [], manual_conf: false,
    conf_stale: false, custom_conf: null, www_redirect: 'off', tls_profile: 'modern',
    tls_min: 'TLSv1.2', hsts: false, hsts_max_age: 0, hsts_include_sub: false,
    hsts_preload: false, rewrite_preset: 'none', rewrite_custom: null,
    conf_external: false, ip_allow: null, ip_deny: null, auth_basic: false,
    auth_user: null, lb_policy: '', proxy_connect_timeout: 60,
    proxy_send_timeout: 60, proxy_read_timeout: 60, log_access: false,
    log_error: false, log_error_level: 'error', remark: '', last_applied_at: 1,
  } as Site
}

async function mountSites(opts: { enabled?: boolean; webserver?: boolean } = {}) {
  let current = makeSite(opts.enabled ?? true)
  const routes: Record<string, FakeRoute> = {
    [API.sites.list()]: () => [current],
    [API.certs.list()]: [],
    [API.certs.renewSweep()]: { last_at: 0, last_queued: 0, next_at: 0 },
    [API.sites.root()]: { site_root: '/www' },
    [API.sites.patch(7)]: (ctx: { body: unknown }) => {
      const body = ctx.body as { enabled: boolean }
      current = { ...current, enabled: body.enabled, deployed: body.enabled }
      return current
    },
    [API.sites.reload(7)]: {},
  }
  m = await mountView({
    component: SitesView,
    perms: ['site.manage', 'webserver.manage', 'system.view'],
    caps: opts.webserver === false
      ? capsAllOk({ [CAP.WEBSERVER_MANAGE]: { supported: false, backend: null, reason: '未检测到' } })
      : capsAllOk(),
    routes,
  })
  return m
}

function toggleBtn(): HTMLButtonElement {
  const btns = [...document.querySelectorAll<HTMLButtonElement>('.col-actions button')]
  if (btns.length !== 5) throw new Error(`操作按钮数=${btns.length}，应为 5（定位失效会静默空集通过）`)
  // 顺序：编辑 / 重载 / 停止-启动 / 证书 / 删除。不能用 title 找——能力缺失时 title 会变成「需 Web 服务器」。
  return btns[2]
}

function siteRow(): HTMLTableRowElement {
  const hit = [...document.querySelectorAll<HTMLTableRowElement>('tbody tr')]
    .find((tr) => tr.textContent?.includes('demo-site'))
  if (!hit) throw new Error('找不到站点行（定位失效会静默空集通过）')
  return hit
}

describe('站点行级停止/启动', () => {
  it('停止只翻 enabled，站点定义仍留在列表；状态翻转后按钮换成启动', async () => {
    const mm = await mountSites({ enabled: true })
    expect(toggleBtn().textContent).toContain('停止')
    expect(siteRow().textContent).toContain('运行中')

    toggleBtn().click()
    await mm.flush()
    expect(mm.fake.count(API.sites.patch(7), 'PATCH')).toBe(1)
    expect(mm.fake.lastBody(API.sites.patch(7), 'PATCH')).toEqual({ enabled: false })
    expect(siteRow().textContent).toContain('demo-site')
    expect(siteRow().textContent).toContain('已停用')
    expect(toggleBtn().textContent).toContain('启动')
  })

  it('已停用站点可再次启动，PATCH 只带 enabled=true', async () => {
    const mm = await mountSites({ enabled: false })
    expect(toggleBtn().textContent).toContain('启动')
    toggleBtn().click()
    await mm.flush()
    expect(mm.fake.lastBody(API.sites.patch(7), 'PATCH')).toEqual({ enabled: true })
    expect(siteRow().textContent).toContain('运行中')
  })

  it('未检测到 Web 服务器时按钮置灰并说明原因，不假装能停/启', async () => {
    await mountSites({ enabled: true, webserver: false })
    expect(toggleBtn().disabled).toBe(true)
    expect(toggleBtn().title).toContain('需 Web 服务器')
  })

  it('启动请求在途时同一行按钮切换为「停止」，点击会再发 PATCH enabled=false 中断', async () => {
    let current = makeSite(false)
    let patchCalls = 0
    let releaseStart!: () => void
    const startGate = new Promise<void>((r) => { releaseStart = r })
    m = await mountView({
      component: SitesView,
      perms: ['site.manage', 'webserver.manage', 'system.view'],
      caps: capsAllOk(),
      routes: {
        [API.sites.list()]: () => [current],
        [API.certs.list()]: [],
        [API.certs.renewSweep()]: { last_at: 0, last_queued: 0, next_at: 0 },
        [API.sites.root()]: { site_root: '/www' },
        [API.sites.patch(7)]: async (ctx: { body: unknown }) => {
          patchCalls++
          if (patchCalls === 1) await startGate
          const body = ctx.body as { enabled: boolean }
          current = { ...current, enabled: body.enabled, deployed: body.enabled }
          return current
        },
      },
    })
    expect(toggleBtn().textContent).toContain('启动')
    toggleBtn().click()
    await m.flush()
    // 启动还没返回：按钮已切换成「停止」且可点，提示可中断
    expect(toggleBtn().textContent).toContain('停止')
    expect(toggleBtn().disabled).toBe(false)
    expect(toggleBtn().title).toContain('中断')
    toggleBtn().click()
    await m.flush()
    expect(m.fake.count(API.sites.patch(7), 'PATCH')).toBe(2)
    expect(m.fake.lastBody(API.sites.patch(7), 'PATCH')).toEqual({ enabled: false })
    releaseStart()
    await m.flush()
  })
})
