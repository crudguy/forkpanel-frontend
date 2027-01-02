// @vitest-environment jsdom
/**
 * 站点列表「批量启用/停用」的真挂载行为测试（P2-1）。
 *
 * 判据走 DOM 勾选 + 逐站 PATCH 次数/体，不读源码字符串：
 * ① 勾选 2 站 → 批量栏出现「停用」；
 * ② 点「停用」→ 逐站发 PATCH（count=2）且 body 恒为 { enabled:false }；
 * ③ 刷新后行状态翻转为「已停用」，且选择被清空（批量栏消失）。
 * 负向对照：若实现退化成「整表一个请求」或漏发某站，count 会红。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { type Site } from '@/api/types'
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

function makeSite(id: number, name: string, enabled: boolean): Site {
  return {
    id, name, domains: [`${name}.example.com`], root: `/www/${name}`,
    kind: 'static', enabled, deployed: enabled, tls: false,
    waf_enabled: false, waf_profile: null, waf_rate_per_sec: null, waf_burst: null,
    waf_conn_max: null, waf_observe: false, waf_uri_rate_rules: [], waf_conn_idle_timeout: null, waf_method_allow: [],
    upstreams: null, fpm: null, spa: false,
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

async function mountSites(sites: Site[]) {
  const state = new Map(sites.map(s => [s.id, { ...s }] as const))
  const routes: Record<string, FakeRoute> = {
    [API.sites.list()]: () => [...state.values()],
    [API.certs.list()]: [],
    [API.certs.renewSweep()]: { last_at: 0, last_queued: 0, next_at: 0 },
    [API.sites.root()]: { site_root: '/www' },
    [API.sites.patch(1)]: (ctx: { body: unknown }) => {
      const b = ctx.body as { enabled: boolean }
      state.set(1, { ...(state.get(1)!), enabled: b.enabled, deployed: b.enabled })
      return state.get(1)
    },
    [API.sites.patch(2)]: (ctx: { body: unknown }) => {
      const b = ctx.body as { enabled: boolean }
      state.set(2, { ...(state.get(2)!), enabled: b.enabled, deployed: b.enabled })
      return state.get(2)
    },
  }
  m = await mountView({
    component: SitesView,
    perms: ['site.manage', 'webserver.manage', 'system.view'],
    caps: capsAllOk(),
    routes,
  })
  return m
}

function selectByLabel(): HTMLInputElement[] {
  // 第 0 个是表头「全选筛选结果」复选框，真正可勾选的站点行复选框从第 1 个开始
  return [...document.querySelectorAll<HTMLInputElement>('.col-sel input[type="checkbox"]')]
}

function rowChecks(): HTMLInputElement[] {
  return selectByLabel().slice(1)
}

function rowText(name: string): string {
  const hit = [...document.querySelectorAll<HTMLTableRowElement>('tbody tr')]
    .find((tr) => tr.textContent?.includes(name))
  if (!hit) throw new Error(`找不到站点行 ${name}（定位失效会静默空集通过）`)
  return hit.textContent ?? ''
}

function batchBar(): HTMLElement {
  const bar = document.querySelector<HTMLElement>('.batch-bar')
  if (!bar) throw new Error('批量栏不存在（未勾选不应出现，勾选后缺失=定位失效）')
  return bar
}

function batchBtn(text: string): HTMLButtonElement {
  const hit = [...batchBar().querySelectorAll<HTMLButtonElement>('button')]
    .find((b) => b.textContent?.trim() === text)
  if (!hit) throw new Error(`批量栏找不到「${text}」按钮（定位失效会静默空集通过）`)
  return hit
}

describe('站点列表 · 批量停用（P2-1）', () => {
  it('勾选 2 站后点「停用」→ 逐站 PATCH {enabled:false} 各一次，刷新后翻为已停用并清空选择', async () => {
    await mountSites([makeSite(1, 'site-a', true), makeSite(2, 'site-b', true)])
    const boxes = rowChecks()
    expect(boxes.length, '应渲染出 2 个可勾选站点行（不含表头全选）').toBe(2)
    boxes[0].click(); boxes[1].click()
    await m!.flush()

    expect(batchBar().querySelector('.batch-count')?.textContent).toContain('2')
    batchBtn('停用').click()
    await m!.flush()

    expect(m!.fake.count(API.sites.patch(1), 'PATCH')).toBe(1)
    expect(m!.fake.count(API.sites.patch(2), 'PATCH')).toBe(1)
    expect(m!.fake.lastBody(API.sites.patch(1), 'PATCH')).toEqual({ enabled: false })
    expect(m!.fake.lastBody(API.sites.patch(2), 'PATCH')).toEqual({ enabled: false })

    expect(rowText('site-a')).toContain('已停用')
    expect(rowText('site-b')).toContain('已停用')
    // 选择清空：批量栏应消失
    expect(document.querySelector('.batch-bar')).toBeNull()
  })
})
