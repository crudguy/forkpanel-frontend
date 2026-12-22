// @vitest-environment jsdom
/**
 * WAF 页「草稿未应用 → 离开守卫」的真挂载行为测试（P2-4）。
 *
 * 背景：WAF 三组规则表单（档位 / 限速 / IP / 方法白名单 / 空闲超时）填到一半
 * 切路由 = 全丢。本页用 beforeunload（浏览器原生弹窗）挡「带未应用改动切走」，
 * 不引入 beforeRouteLeave（会打断 v-show 保状态）。
 *
 * 判据走 defineExpose 暴露的 `getDirtyCount()` / `isLeaveBlock()`：
 * ① 干净加载（drafts 重置为生效值）→ dirtyCount=0、leaveBlock=false；
 * ② 改草稿（开弹窗填值保存）→ dirtyCount>0、watch 触发 leaveBlock=true；
 * ③ 应用成功（load() 复位）→ leaveBlock=false；
 * ④ 负向对照：beforeunload 在 dirtyCount=0 时不 preventDefault。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { ref } from 'vue'
import { API } from '@/api/endpoints'
import { CAP, type Site } from '@/api/types'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import type { FakeRoute } from '@/test/apiFake'
import WafView from '@/views/WafView.vue'

type WafExposed = { getDirtyCount: () => number; isLeaveBlock: () => boolean }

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
  const componentRef = ref<unknown>(null)
  m = await mountView({
    component: WafView,
    routes,
    caps: capsAllOk({ [CAP.WEBSERVER_MANAGE]: { supported: true, backend: opts.backend ?? 'nginx' } }),
    perms: ['site.view', 'site.manage', 'waf.view', 'waf.manage'],
    componentRef,
  })
  return m
}

function exposed(m: Mounted): WafExposed {
  return m.componentRef as unknown as WafExposed
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === text)
}

/** 直接调 beforeunload 事件处理逻辑（jsdom 下 window 事件可同步构造）。 */
function fireBeforeUnload(): boolean {
  const ev = new Event('beforeunload', { cancelable: true })
  // beforeunload 的 preventDefault 由浏览器弹窗机制决定，jsdom 下我们直接看
  // handler 是否调了 preventDefault（通过取消标志近似）。
  window.dispatchEvent(ev)
  return ev.defaultPrevented
}

describe('WafView · 草稿未应用离开守卫（P2-4）', () => {
  it('干净加载：dirtyCount=0 且 leaveBlock=false，beforeunload 不挡', async () => {
    const m = await mountWaf()
    const inst = exposed(m)
    expect(inst.getDirtyCount(), '首次加载草稿=生效值，应干净').toBe(0)
    expect(inst.isLeaveBlock(), '未改草稿不应置位').toBe(false)
    // 负向对照：干净时 beforeunload 不 preventDefault
    expect(fireBeforeUnload(), 'dirtyCount=0 时 beforeunload 应放行').toBe(false)
  })

  it('★ 改草稿 → dirtyCount>0 且 leaveBlock 置位；beforeunload 开始挡', async () => {
    const m = await mountWaf()
    const inst = exposed(m)

    // 开「方法白名单」弹窗改一个方法保存为草稿
    const methodBtn = buttonByText(m.host, '方法 +')
    expect(methodBtn, '档位格下应有方法入口').toBeTruthy()
    methodBtn!.click()
    await m.flush()
    // 勾一个方法（默认勾选 7 种常用，改成只勾 GET）
    const all = document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"][aria-label]')
    const getCb = [...all].find(i => i.getAttribute('aria-label') === '允许 GET 方法')
    expect(getCb, '弹窗应有 GET 方法勾选框').toBeTruthy()
    // 取消其它方法，保留 GET
    for (const cb of all) {
      if (cb !== getCb && cb.checked) {
        cb.click()
        await m.flush()
      }
    }
    buttonByText(document.body, '保存草稿')!.click()
    await m.flush()

    expect(inst.getDirtyCount(), '改方法白名单后应有 1 个未应用站点').toBe(1)
    expect(inst.isLeaveBlock(), 'dirtyCount 0→1 应触发 watch 置位').toBe(true)
    // 置位后 beforeunload 应挡（preventDefault）
    expect(fireBeforeUnload(), 'leaveBlock=true 时 beforeunload 应 preventDefault').toBe(true)
  })

  it('★ 应用成功后 load() 复位 leaveBlock，beforeunload 恢复放行', async () => {
    const m = await mountWaf()
    const inst = exposed(m)

    // 改草稿置位
    buttonByText(m.host, '方法 +')!.click()
    await m.flush()
    const all = document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"][aria-label]')
    const getCb = [...all].find(i => i.getAttribute('aria-label') === '允许 GET 方法')
    for (const cb of all) {
      if (cb !== getCb && cb.checked) { cb.click(); await m.flush() }
    }
    buttonByText(document.body, '保存草稿')!.click()
    await m.flush()
    expect(inst.isLeaveBlock()).toBe(true)

    // 点「应用全部」→ applyAll → load(true) → leaveBlock 复位
    buttonByText(m.host, '应用全部（1）')!.click()
    await m.flush()

    expect(inst.getDirtyCount(), '应用后草稿被重置，应干净').toBe(0)
    expect(inst.isLeaveBlock(), 'load() 必须复位 leaveBlock（否则下次干净态也挡）').toBe(false)
    expect(fireBeforeUnload(), '复位后 beforeunload 应恢复放行').toBe(false)
  })
})
