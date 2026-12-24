// @vitest-environment jsdom
/**
 * 网站编辑弹窗 WAF 区块行为测试：
 * ① 「在 WAF 页统一配置」收进 WAF 标题行（不再独占整行网格），仅编辑态出现；
 * ② 打开弹窗拉策略模板列表，选中即预填档位/限速/并发/IP 并开启 WAF；
 *    模板不含观察模式，按 WAF 页套用口径置回 false；选后回到占位项；
 * ③ 模板列表为空或拉取失败时不显示选择器，弹窗其余内容不受影响。
 */
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { API } from '@/api/endpoints'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import { fakeError, type FakeRoute } from '@/test/apiFake'
import type { Site, WafTemplate } from '@/api/types'
import SiteFormDialog from '@/components/SiteFormDialog.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

beforeAll(() => {
  // jsdom 没有 Element.prototype.scrollTo：useSectionNav.resetTop() 打开弹窗时会调。
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {}
})

const CONF = { path: '/etc/nginx/conf.d/demo.conf', content: '', manual: false, stale: false }

const SITE = {
  id: 7, name: 'demo-site', domains: ['demo.example.com'], root: '/www/demo',
  kind: 'static', enabled: true, deployed: true, tls: true,
  waf_enabled: false, waf_profile: null, waf_rate_per_sec: null, waf_burst: null,
  waf_conn_max: null, waf_observe: false, waf_uri_rate_rules: [], waf_conn_idle_timeout: null,
  waf_method_allow: [], upstreams: null, fpm: null, spa: false,
  redirect_target: null, redirect_code: null, routes: [], manual_conf: false,
  conf_stale: false, custom_conf: null, www_redirect: 'off', tls_profile: 'modern',
  tls_min: 'TLSv1.2', hsts: false, hsts_max_age: 0, hsts_include_sub: false,
  hsts_preload: false, rewrite_preset: 'none', rewrite_custom: null,
  conf_external: false, ip_allow: null, ip_deny: null, auth_basic: false,
  auth_user: null, lb_policy: '', proxy_connect_timeout: 60,
  proxy_send_timeout: 60, proxy_read_timeout: 60, log_access: false,
  log_error: false, log_error_level: 'error', remark: '', last_applied_at: 1,
} as Site

const TPL: WafTemplate = {
  id: 3, name: '严格防护', waf_profile: 'strict',
  rate_per_sec: 50, burst: 100, conn_max: 20,
  uri_rate_rules: [{ prefix: '/api', rate_per_sec: 5, burst: 10 }],
  conn_idle_timeout: 30,
  method_allow: ['GET', 'POST'],
  ip_allow: ['192.168.1.10', '10.0.0.0/24'], ip_deny: ['1.2.3.4'],
  created_at: 1, updated_at: 1,
}

async function openDialog(site: Site | null = SITE, tplRoute: FakeRoute = [TPL]) {
  const open = ref(false)
  const Wrapper = defineComponent({
    name: 'SiteFormDialogWrapper',
    setup() {
      return () => h(SiteFormDialog, {
        open: open.value,
        site,
        certs: [],
        sweep: { last_at: 0, last_queued: 0, next_at: 0 },
        siteRoot: '/www',
      })
    },
  })
  m = await mountView({
    component: Wrapper,
    routes: { [API.sites.conf(7)]: CONF, [API.waf.templates.list()]: tplRoute },
    caps: capsAllOk(),
    perms: ['site.view', 'site.manage', 'ssl.manage', 'webserver.manage', 'system.view'],
  })
  open.value = true
  await m.flush()
  return m
}

function modal(): HTMLElement {
  const el = document.querySelector<HTMLElement>('.modal.wide.site-modal')
  if (!el) throw new Error('网站编辑弹窗没渲染（定位失效会静默空集通过）')
  return el
}

function tplSelect(root: HTMLElement): HTMLSelectElement {
  const sel = root.querySelector<HTMLSelectElement>('.waf-head select.waf-tpl')
  if (!sel) throw new Error('找不到 WAF 策略模板选择器')
  return sel
}

function chkByText(root: HTMLElement, text: string): HTMLInputElement {
  // 「启用 WAF」随 WAF 标题行提到 .waf-head，已不在 .waf 区块内；
  // 只查 .waf label 是重构前的假设，会让本用例在实现正确时报「找不到复选框」。
  const label = [...root.querySelectorAll<HTMLElement>('.waf-head label, .waf label')]
    .find((l) => (l.textContent ?? '').includes(text))
  const cb = label?.querySelector<HTMLInputElement>('input[type="checkbox"]')
  if (!cb) throw new Error(`找不到复选框：${text}`)
  return cb
}

function setSelect(sel: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  if (!setter) throw new Error('HTMLSelectElement.prototype.value 没有 setter（环境异常）')
  setter.call(sel, value)
  sel.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('网站编辑弹窗 · WAF 标题行与 /waf 入口', () => {
  it('编辑态：/waf 入口收进 WAF 标题行（不再独占整行），模板选择器来自模板接口', async () => {
    const mm = await openDialog()
    const root = modal()
    const head = root.querySelector<HTMLElement>('.waf-head')
    expect(head, 'WAF 标题行应存在').toBeTruthy()
    expect(root.querySelector('.waf-goto-row'), '旧入口行已移除').toBeNull()
    expect(head?.querySelector('.waf-on')?.textContent?.trim()).toBe('启用 WAF')
    const link = head?.querySelector<HTMLAnchorElement>('a.waf-goto')
    expect(link, '编辑态应有 /waf 入口').toBeTruthy()
    expect(link?.textContent?.trim()).toBe('在 WAF 页统一配置')
    const href = link?.getAttribute('href') ?? ''
    expect(href).toContain('/waf')
    expect(href).toContain('site=demo-site')
    expect(mm.fake.count(API.waf.templates.list(), 'GET'), '打开弹窗应拉一次策略模板').toBe(1)
    const sel = head?.querySelector<HTMLSelectElement>('select.waf-tpl')
    expect(sel, '模板列表非空时应出现策略模板选择器').toBeTruthy()
    expect(sel?.options.length, '占位项 + 1 个模板').toBe(2)
    expect(sel?.value).toBe('0')
    expect(sel?.textContent).toContain('严格防护')
  })

  it('新建态：没有 /waf 入口，但同样可套用策略模板', async () => {
    await openDialog(null)
    const root = modal()
    expect(root.querySelector('.waf-head .waf-goto'), '新建尚无站点名，不渲染 /waf 入口').toBeNull()
    expect(root.querySelector('.waf-head .waf-on')?.textContent?.trim()).toBe('启用 WAF')
    expect(root.querySelector('.waf-head select.waf-tpl'), '新建态也可套用模板').toBeTruthy()
  })
})

describe('网站编辑弹窗 · 套用 WAF 策略模板', () => {
  it('选中即预填档位/限速/并发/IP 并强制开启 WAF；再次套用覆盖手改值与观察模式', async () => {
    const mm = await openDialog()
    const root = modal()
    expect(chkByText(root, '启用 WAF').checked).toBe(false)
    const sel = tplSelect(root)
    setSelect(sel, String(TPL.id))
    await mm.flush()
    expect(sel.value, '选后回到占位项，避免误以为站点绑定了模板').toBe('0')
    expect(chkByText(root, '启用 WAF').checked, '套用模板即开启 WAF').toBe(true)
    expect(root.querySelector<HTMLSelectElement>('[data-f="wafProfile"] select')?.value).toBe('strict')
    expect(root.querySelector<HTMLInputElement>('[data-f="wafRate"] input')?.value).toBe('50')
    expect(root.querySelector<HTMLInputElement>('[data-f="wafBurst"] input')?.value).toBe('100')
    expect(root.querySelector<HTMLInputElement>('[data-f="wafConnMax"] input')?.value).toBe('20')
    const ips = root.querySelectorAll<HTMLTextAreaElement>('.waf .waf-ip textarea')
    expect(ips[0]?.value).toBe('192.168.1.10, 10.0.0.0/24')
    expect(ips[1]?.value).toBe('1.2.3.4')
    expect(chkByText(root, '观察模式').checked).toBe(false)
    // 细项（051）：模板带下来的方法/路径/超时以摘要形式可见，提示会随保存下发
    expect(root.textContent).toContain('已带方法白名单 2 项 / 路径限速 1 条 / 空闲超时 30')

    chkByText(root, '观察模式').click()
    await mm.flush()
    expect(chkByText(root, '观察模式').checked).toBe(true)
    setSelect(tplSelect(root), String(TPL.id))
    await mm.flush()
    expect(chkByText(root, '观察模式').checked, '模板不含观察模式，再次套用按口径置回 false').toBe(false)
  })

  it('模板列表为空时不显示选择器', async () => {
    await openDialog(SITE, [])
    const root = modal()
    expect(root.querySelector('.waf-head .waf-on')?.textContent?.trim()).toBe('启用 WAF')
    expect(root.querySelector('.waf-tpl'), '无模板时不渲染空下拉').toBeNull()
  })

  it('模板拉取失败只降级隐藏选择器，不阻塞弹窗其余内容', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await openDialog(SITE, fakeError(500, 10001, '模板列表失败'))
      const root = modal()
      expect(root.querySelector('.waf-head .waf-on')?.textContent?.trim()).toBe('启用 WAF')
      expect(root.querySelector('.waf-tpl'), '拉取失败不渲染选择器').toBeNull()
      expect(root.querySelector('.waf'), 'WAF 手动配置区仍正常渲染').toBeTruthy()
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})
