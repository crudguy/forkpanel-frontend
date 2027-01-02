// @vitest-environment jsdom
/**
 * 网站编辑弹窗「高级配置」的真挂载行为测试：
 * ① HSTS 未勾选时不渲染附加项；勾选后附加项收进 .hsts-sub，单独一行排在启用勾选下方
 *    （含 max-age 输入、含子域、preload），不可撤回警告另起整宽行；取消勾选后整组收起；
 * ② 「TLS 版本下限」与「加密套件档位」是两个独立下拉，互不联动；
 *    strict 档文案不再声称「仅 TLSv1.3」（协议版本由 tls_min 控制，档位只管套件）；
 * ③ 站点日志的「错误级别」与「记录错误日志」同处 .log-row（一行显示），
 *    未勾选时不渲染级别下拉。
 */
import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { API } from '@/api/endpoints'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import type { Site } from '@/api/types'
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
  // jsdom 没有 Element.prototype.scrollTo：useSectionNav.resetTop() 打开弹窗时会调，
  // 缺了它每个用例都冒 unhandled rejection（与 AppFormDialog 行为测试同款 stub）。
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {}
})

const ROUTES = {
  [API.sites.conf(7)]: { path: '/etc/nginx/conf.d/demo.conf', content: '', manual: false, stale: false },
  // 打开弹窗会顺带拉 WAF 策略模板（用例不关心选择器，给空列表即可）。
  [API.waf.templates.list()]: [],
}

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

async function openEdit() {
  const open = ref(false)
  const Wrapper = defineComponent({
    name: 'SiteFormDialogWrapper',
    setup() {
      return () => h(SiteFormDialog, {
        open: open.value,
        site: SITE,
        certs: [],
        sweep: { last_at: 0, last_queued: 0, next_at: 0 },
        siteRoot: '/www',
      })
    },
  })
  m = await mountView({
    component: Wrapper,
    routes: ROUTES,
    caps: capsAllOk(),
    perms: ['site.manage', 'ssl.manage', 'webserver.manage', 'system.view'],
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

function hstsToggle(root: HTMLElement): HTMLInputElement {
  const label = [...root.querySelectorAll<HTMLElement>('label.chk-row')]
    .find((l) => l.textContent?.includes('启用 HSTS'))
  const cb = label?.querySelector<HTMLInputElement>('input[type="checkbox"]')
  if (!cb) throw new Error('找不到「启用 HSTS」复选框')
  return cb
}

function advSelect(root: HTMLElement, labelText: string): HTMLSelectElement {
  const label = [...root.querySelectorAll<HTMLElement>('.adv > label.blk')]
    .find((l) => (l.textContent ?? '').trim().startsWith(labelText))
  const sel = label?.querySelector<HTMLSelectElement>('select')
  if (!sel) throw new Error(`找不到「${labelText}」下拉`)
  return sel
}

function setSelect(sel: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  if (!setter) throw new Error('HTMLSelectElement.prototype.value 没有 setter（环境异常）')
  setter.call(sel, value)
  sel.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('网站编辑 · 高级配置 HSTS 展开组', () => {
  it('默认收起；勾选后附加项收进下方单独一行 .hsts-sub，取消勾选整组收起', async () => {
    const mm = await openEdit()
    const root = modal()
    expect(root.querySelector('.hsts-sub'), '未勾选 HSTS 时不该渲染附加项').toBeNull()

    const cb = hstsToggle(root)
    expect(cb.checked).toBe(false)
    cb.click()
    await mm.flush()

    const sub = root.querySelector<HTMLElement>('.hsts-sub')
    expect(sub, '勾选 HSTS 后应出现下方单独一行附加项组 .hsts-sub').toBeTruthy()
    expect(sub?.querySelector('input[type="number"]'), '组内应有 max-age 数值框').toBeTruthy()
    expect(sub?.querySelectorAll('input[type="checkbox"]').length, '组内应有两个复选框（含子域 / preload）').toBe(2)
    expect(sub?.textContent).toContain('含子域')
    expect(sub?.textContent).toContain('加入 preload 列表')
    expect(sub?.querySelector('.adv-warn')?.textContent).toContain('无法撤回')

    hstsToggle(root).click()
    await mm.flush()
    expect(root.querySelector('.hsts-sub'), '取消勾选后附加项应随组收起').toBeNull()
  })
})

describe('网站编辑 · TLS 版本下限与加密套件档位互不冲突', () => {
  it('两个下拉独立生效、互不联动；strict 文案不再声称「仅 TLSv1.3」', async () => {
    const mm = await openEdit()
    const root = modal()
    const tlsMin = advSelect(root, 'TLS 版本下限')
    const tlsProfile = advSelect(root, '加密套件档位')
    expect(tlsMin.value).toBe('TLSv1.2')
    expect(tlsProfile.value).toBe('modern')

    setSelect(tlsMin, 'TLSv1.3')
    await mm.flush()
    expect(tlsMin.value).toBe('TLSv1.3')
    expect(tlsProfile.value, '改协议版本不得联动改套件档位').toBe('modern')

    setSelect(tlsProfile, 'strict')
    await mm.flush()
    expect(tlsProfile.value).toBe('strict')
    expect(tlsMin.value, '改套件档位不得联动改协议版本').toBe('TLSv1.3')

    const strictOpt = [...tlsProfile.options].find((o) => o.value === 'strict')
    expect(strictOpt?.textContent).toContain('前向保密')
    expect(strictOpt?.textContent, 'strict 只收窄套件，不得声称仅 TLSv1.3').not.toContain('仅 TLSv1.3')
  })
})

describe('网站编辑 · 站点日志错误级别与「记录错误日志」同行', () => {
  it('勾选后级别下拉与勾选同属一个 .log-row；未勾选时级别不渲染', async () => {
    const mm = await openEdit()
    const root = modal()
    expect(root.querySelector('.log-level'), '未开启错误日志时不该渲染级别下拉').toBeNull()

    const errChk = [...root.querySelectorAll<HTMLElement>('label.chk-row')]
      .find((l) => l.textContent?.includes('记录错误日志'))
    const cb = errChk?.querySelector<HTMLInputElement>('input[type="checkbox"]')
    if (!cb) throw new Error('找不到「记录错误日志」复选框')
    // 勾选行自身被 .log-row 包住（电平提示不会把左栏高度拉歪）
    expect(errChk?.parentElement?.classList.contains('log-row'), '勾选行应是 .log-row 的子项').toBe(true)

    cb.click()
    await mm.flush()
    const row = errChk?.parentElement
    expect(row?.querySelector('.log-level select'), '级别下拉应与勾选同行（同一 .log-row 内）').toBeTruthy()
    expect(row?.querySelectorAll('label').length, '同一行内只应有勾选与级别两个 label').toBe(2)
  })
})
