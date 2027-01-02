// @vitest-environment jsdom
/**
 * WAF 页「取消站点勾选 → 应用」的 apply 体完整性（回归）。
 *
 * 现场：多路由 / 整站重定向站点在本页取消 WAF 后点应用，前端一直报 400
 * （后端要求 `routes` / `redirect_target` 必填），WAF 设置永远不落库；
 * 静态 SPA 站则被静默关掉 SPA 回退。原因都是 `siteBase()` 漏回传 kind 专属字段。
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

const site = (p: Partial<Site>): Site =>
  ({
    id: 1,
    name: 'a.com',
    domains: ['a.com'],
    root: '/var/www/a',
    kind: 'static',
    enabled: true,
    deployed: true,
    spa: false,
    routes: [],
    redirect_target: null,
    redirect_code: null,
    upstreams: null,
    fpm: null,
    waf_enabled: true,
    waf_profile: 'basic',
    waf_rate_per_sec: 0,
    waf_burst: 0,
    waf_conn_max: 0,
    waf_observe: false,
    waf_uri_rate_rules: [],
    waf_conn_idle_timeout: null,
    waf_method_allow: [],
    ip_allow: null,
    ip_deny: null,
    ...p,
  }) as Site

async function mountWaf(sites: Site[]) {
  const routes: Record<string, FakeRoute> = {
    [API.sites.list()]: sites,
    [API.waf.templates.list()]: [],
    [API.waf.events.list()]: [],
    [API.waf.alert.get()]: { enabled: false, threshold: 10, window_min: 5 },
    [API.sites.apply()]: () => ({}),
  }
  m = await mountView({
    component: WafView,
    routes,
    caps: capsAllOk({ [CAP.WEBSERVER_MANAGE]: { supported: true, backend: 'nginx' } }),
    perms: ['site.view', 'site.manage', 'waf.view', 'waf.manage'],
  })
  return m
}

function btn(prefix: string): HTMLButtonElement {
  const b = [...m!.host.querySelectorAll('button')].find((x) => x.textContent?.trim().startsWith(prefix))
  if (!b) throw new Error(`找不到按钮「${prefix}」`)
  return b as HTMLButtonElement
}

describe('WAF 页应用体：kind 专属字段必须回传', () => {
  it('★ 多路由站取消勾选 → 应用体仍带全量 routes；重定向站带 target/code；SPA 站带 spa', async () => {
    const routes: Site['routes'] = [{ prefix: '/', kind: 'static', spa: true }]
    const sites = [
      site({ id: 1, name: 'spa.com', kind: 'static', spa: true }),
      site({ id: 2, name: 'go.com', kind: 'redirect', redirect_target: 'https://new.com', redirect_code: 302 }),
      site({ id: 3, name: 'multi.com', kind: 'routed', routes }),
    ]
    await mountWaf(sites)

    for (const s of sites) {
      const cb = m!.host.querySelector<HTMLInputElement>(
        `input[type="checkbox"][aria-label="${s.name} 启用 WAF"]`,
      )
      expect(cb, `${s.name} 应有 WAF 勾选框`).toBeTruthy()
      cb!.click()
    }
    await m!.flush()

    btn('应用全部').click()
    await m!.flush()

    const bodies = m!.fake.calls
      .filter((c) => c.url === API.sites.apply() && c.method === 'POST')
      .map((c) => c.body as Record<string, unknown>)
    expect(bodies).toHaveLength(3)

    const byName = (n: string) => bodies.find((b) => b.name === n)!
    expect(byName('spa.com')).toMatchObject({ waf: { enabled: false }, spa: true })
    expect(byName('go.com')).toMatchObject({
      waf: { enabled: false },
      redirect_target: 'https://new.com',
      redirect_code: 302,
    })
    expect(byName('multi.com')).toMatchObject({ waf: { enabled: false }, routes })
  })
})
