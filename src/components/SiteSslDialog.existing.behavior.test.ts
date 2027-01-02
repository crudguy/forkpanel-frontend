// @vitest-environment jsdom
/**
 * `SiteSslDialog`「使用已有证书」行为测试（真挂载）。
 *
 * 已有站点导入证书必须走完整链路：打开签发弹窗 → 选「使用已有证书」→ 录入
 * （粘贴 PEM / 服务器路径 / 证书列表）→ 提交 → 请求体真正带上来源字段；
 * 校验不过时不发请求，错误落在弹窗本层（sslErr）而不是被遮罩挡在后面。
 */
import { describe, it, expect, afterEach } from 'vitest'
import SiteSslSection from '@/components/SiteSslSection.vue'
import { mountView, type Mounted } from '@/test/mount'
import { API } from '@/api/endpoints'
import type { FakeRoute } from '@/test/apiFake'
import type { Cert, Site } from '@/api/types'

const site = {
  id: 7, name: 'demo', domains: ['demo.example.com'], root: '/var/www/demo',
  kind: 'static', enabled: true, deployed: true, tls: false,
  waf_enabled: false, waf_profile: null, waf_rate_per_sec: null, waf_burst: null,
  waf_conn_max: null, waf_observe: false, upstreams: null, fpm: null, spa: false,
  redirect_target: null, redirect_code: null, routes: [], manual_conf: false,
} as unknown as Site

const CERT: Cert = {
  id: 7, domain: 'demo.example.com', issuer: "Let's Encrypt", not_after: 1893456000,
  days_left: 60, auto_renew: true, renew_state: 'ok', source: 'acme',
}

const BASE_PROPS = {
  site,
  certs: [CERT],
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

function routes(apply: FakeRoute = {}): Record<string, FakeRoute> {
  return {
    [API.dns.creds()]: { items: [] },
    [API.sites.sslApply(7)]: apply,
  }
}

async function openDialog(mount: Mounted) {
  const btn = Array.from(mount.host.querySelectorAll('button'))
    .find((b) => b.textContent?.includes('申请证书'))
  expect(btn, '「申请证书」按钮必须真实渲染').toBeTruthy()
  btn!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await mount.flush()
}

function setRadio(host: HTMLElement, value: string) {
  const el = host.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)
  expect(el, `没有 value=${value} 的单选项`).toBeTruthy()
  el!.checked = true
  el!.dispatchEvent(new Event('change', { bubbles: true }))
}

function setTextarea(el: HTMLTextAreaElement, v: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  if (!setter) throw new Error('HTMLTextAreaElement.prototype.value 没有 setter（环境异常）')
  setter.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function findButton(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button'))
    .find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined
}

describe('SiteSslDialog · 使用已有证书', () => {
  it('默认粘贴 PEM：空粘贴不发请求并在本层报错，粘贴成对后提交 cert_pem/key_pem', async () => {
    m = await mountView({ component: SiteSslSection, props: BASE_PROPS, routes: routes() })
    await m.flush()
    await openDialog(m)

    setRadio(m.host, 'existing')
    await m.flush()
    await m.flush()
    const btn = findButton(m.host, '绑定')
    expect(btn, '使用已有证书的提交按钮应为「绑定」').toBeTruthy()

    // 空粘贴：判据拦在前端，不发请求，错误在本层可见
    btn!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await m.flush()
    expect(m.fake.count(API.sites.sslApply(7), 'POST')).toBe(0)
    expect(m.host.textContent).toContain('请粘贴证书 PEM 与私钥 PEM')

    const tas = [...m.host.querySelectorAll<HTMLTextAreaElement>('.ssl-pem')]
    expect(tas, '粘贴来源应有证书链/私钥两个 textarea').toHaveLength(2)
    setTextarea(tas[0], 'CERT-PEM')
    setTextarea(tas[1], 'KEY-PEM')
    await m.flush()

    findButton(m.host, '绑定')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    for (let i = 0; i < 4; i++) await m.flush()

    expect(m.fake.count(API.sites.sslApply(7), 'POST')).toBe(1)
    expect(m.fake.lastBody(API.sites.sslApply(7), 'POST')).toMatchObject({
      domains: ['demo.example.com'],
      method: 'existing',
      cert_pem: 'CERT-PEM',
      key_pem: 'KEY-PEM',
      cert_id: null,
      fullchain: null,
      key: null,
    })
    m.fake.assertClean()
  })

  it('切到「从证书列表选择」：选项来自 certs prop，选中后提交 cert_id', async () => {
    m = await mountView({ component: SiteSslSection, props: BASE_PROPS, routes: routes() })
    await m.flush()
    await openDialog(m)

    setRadio(m.host, 'existing')
    await m.flush()
    await m.flush()
    setRadio(m.host, 'list')
    await m.flush()

    const sel = m.host.querySelector<HTMLSelectElement>('.modal select')
    expect(sel, '列表来源应渲染证书下拉').toBeTruthy()
    const opts = [...sel!.querySelectorAll('option')].map((o) => (o.textContent ?? '').trim())
    expect(opts.some((t) => t.includes('demo.example.com'))).toBe(true)
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter!.call(sel!, '7')
    sel!.dispatchEvent(new Event('change', { bubbles: true }))
    await m.flush()

    findButton(m.host, '绑定')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    for (let i = 0; i < 4; i++) await m.flush()

    expect(m.fake.count(API.sites.sslApply(7), 'POST')).toBe(1)
    expect(m.fake.lastBody(API.sites.sslApply(7), 'POST')).toMatchObject({
      method: 'existing', cert_id: 7, cert_pem: null, key_pem: null,
    })
    m.fake.assertClean()
  })
})
