// @vitest-environment jsdom
/**
 * `SiteSslSection` 的 dns-01 行为测试（真挂载）。
 *
 * 回归的 P1：站点页渲染 `<SiteSslDialog>` 时**没传 `dnsCreds`**，而弹窗的 DNS-01
 * 路径全靠这个 prop —— 用户从站点页选 dns-01 永远被告知"还没配凭据"，整条路径不可用。
 * 只读源码断言"模板里有 :dns-creds"挡不住取值来源写错/加载时机不对，故这里走完整链路：
 * 打开签发弹窗 → 选 dns-01 → 提交 → 断言 `dns_provider` 真的进了请求体。
 */
import { describe, it, expect, afterEach } from 'vitest'
import SiteSslSection from '@/components/SiteSslSection.vue'
import { mountView, type Mounted } from '@/test/mount'
import { API } from '@/api/endpoints'
import { fakeError, type FakeRoute } from '@/test/apiFake'
import type { DnsCred, Site } from '@/api/types'

function cred(over: Partial<DnsCred> = {}): DnsCred {
  return {
    id: 1,
    provider: 'cloudflare',
    provider_label: 'Cloudflare',
    label: '',
    secret_masked: 'abcd******wxyz',
    zone_hint: '',
    usable: true,
    last_check_at: 0,
    last_check_ok: false,
    last_check_msg: '',
    created_at: 0,
    updated_at: 0,
    ...over,
  }
}

const site = {
  id: 7, name: 'demo', domains: ['demo.example.com'], root: '/var/www/demo',
  kind: 'static', enabled: true, deployed: true, tls: false,
  waf_enabled: false, waf_profile: null, waf_rate_per_sec: null, waf_burst: null,
  waf_conn_max: null, waf_observe: false, upstreams: null, fpm: null, spa: false,
  redirect_target: null, redirect_code: null, routes: [], manual_conf: false,
} as unknown as Site

const BASE_PROPS = {
  site,
  certs: [],
  sweep: { last_at: 0, last_queued: 0, next_at: 0 },
  busy: false,
  canSsl: true,
  sslSupported: true,
  selfSignedSupported: true,
  sslReady: true,
  sslHint: '',
}

let m: Mounted | null = null
afterEach(() => { m?.cleanup(); m = null })

function routes(dns: FakeRoute, apply?: FakeRoute): Record<string, FakeRoute> {
  return {
    [API.dns.creds()]: dns,
    [API.sites.sslApply(7)]: apply ?? { task_id: 't-1' },
  }
}

async function openDialog(mount: Mounted) {
  const btn = Array.from(mount.host.querySelectorAll('button'))
    .find(b => b.textContent?.includes('申请证书'))
  expect(btn, '「申请证书」按钮必须真实渲染').toBeTruthy()
  btn!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await mount.flush()
}

/** 原生 setter 改值 + 派发事件：Vue 受控输入只认真实事件链。 */
function setRadio(host: HTMLElement, value: string) {
  const el = host.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)
  expect(el, `没有 value=${value} 的方式单选项`).toBeTruthy()
  el!.checked = true
  el!.dispatchEvent(new Event('change', { bubbles: true }))
}

function setInput(host: HTMLElement, selector: string, value: string) {
  const el = host.querySelector<HTMLInputElement>(selector)
  expect(el, `找不到输入框 ${selector}`).toBeTruthy()
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(el, value)
  el!.dispatchEvent(new Event('input', { bubbles: true }))
}

function findButton(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button'))
    .find(b => b.textContent?.trim() === text) as HTMLButtonElement | undefined
}

describe('SiteSslSection · dns-01 链路', () => {
  it('站点页打开签发弹窗 → 选 dns-01 → 提交，dns_provider 进入申请载荷', async () => {
    m = await mountView({
      component: SiteSslSection,
      props: BASE_PROPS,
      routes: routes({ items: [cred()] }),
    })
    await m.flush()

    // 挂载时不发请求：列表行还有一份 site=null 的常驻实例
    expect(m.fake.count(API.dns.creds(), 'GET')).toBe(0)

    await openDialog(m)
    expect(m.fake.count(API.dns.creds(), 'GET')).toBe(1)

    setRadio(m.host, 'dns-01')
    await m.flush()
    setInput(m.host, 'input[type="email"]', 'ops@example.com')
    await m.flush()

    const applyBtn = findButton(m.host, '申请')
    expect(applyBtn, '签发弹窗的「申请」按钮必须出现').toBeTruthy()
    expect(applyBtn!.disabled, '凭据可用且已填邮箱时「申请」应可点').toBe(false)
    applyBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await m.flush()

    expect(m.fake.count(API.sites.sslApply(7), 'POST')).toBe(1)
    expect(m.fake.lastBody(API.sites.sslApply(7), 'POST')).toMatchObject({
      domains: ['demo.example.com'],
      method: 'dns-01',
      email: 'ops@example.com',
      // 只有一家可用凭据时自动选中它（dns01Gate 的 resolved），且没有传空串
      dns_provider: 'cloudflare',
    })
    m.fake.assertClean()
  })

  it('凭据列表读取失败时提示"读取失败"而非"还没配"', async () => {
    m = await mountView({
      component: SiteSslSection,
      props: BASE_PROPS,
      routes: routes(fakeError(500, 50000, '后端不可用')),
    })
    await m.flush()
    await openDialog(m)

    setRadio(m.host, 'dns-01')
    await m.flush()

    const text = m.host.textContent ?? ''
    expect(text).toContain('DNS 凭据读取失败')
    // 不能误导成"还没配置凭据"——用户会跑去重配一份已经配过的
    expect(text).not.toContain('还没有配置任何 DNS 提供商凭据')
    m.fake.assertClean()
  })
})
