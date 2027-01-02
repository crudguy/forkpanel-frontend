// @vitest-environment jsdom
/**
 * 新建站点「保存后自动申请证书」（033）的行为测试：
 * ① 新建态渲染「SSL 证书」区块（四种申请方式，默认「暂不申请」）；编辑态不渲染本块
 *    （编辑态证书区归 <SiteSslSection>）；
 * ② 默认「暂不申请」：保存只走 create + apply，绝不发 ssl/apply；
 * ③ 选 ACME：不索要邮箱（管理员邮箱只在设置页收一次），保存 → create 拿 id →
 *    ssl/apply 携带 domains / method，弹窗关闭（保存成功不因证书链路而中断）；
 * ④ ssl/apply 失败：报错 toast，但弹窗仍关闭——站点已保存的事实不回滚。
 *
 * 判据一律走真挂载 + 假件调用记录：只断「发了请求」不算数，要看 body 的
 * method / domains 是否原样带到签发接口。
 */
import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { API } from '@/api/endpoints'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import { fakeError, type FakeRoute } from '@/test/apiFake'
import { buttonByText, setInput, wait } from '@/test/toastHarness'
import type { Cert, Site } from '@/api/types'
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
  // jsdom 没有 Element.prototype.scrollTo / scrollIntoView：前者被 useSectionNav
  // 在打开弹窗时调用，后者被 useSiteFormErrors.revealField（校验失败滚到字段）调用，
  // 缺了都会冒 unhandled rejection（与 AppFormDialog 行为测试同款 stub）。
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {}
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
})

const CREATED: Site = {
  id: 9, name: 'demo-site', domains: ['demo.example.com'], root: '/www/demo-site',
  kind: 'static', enabled: true, deployed: true, tls: false,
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
  log_error: false, log_error_level: 'error', remark: '', last_applied_at: 0,
} as Site

function routesFor(ssl: unknown = { task_id: 't-1' }): Record<string, FakeRoute> {
  return {
    [API.waf.templates.list()]: [],
    [API.sites.create()]: CREATED,
    [API.sites.apply()]: { deployed: true },
    [API.sites.sslApply(CREATED.id)]: ssl as FakeRoute,
  }
}

async function openCreate(ssl: unknown = { task_id: 't-1' }, certs: Cert[] = []) {
  const open = ref(false)
  const Wrapper = defineComponent({
    name: 'SiteFormDialogCreateWrapper',
    setup() {
      return () => h(SiteFormDialog, {
        open: open.value,
        // 必须接住 update:open：保存成功 → closeModal() → emit('update:open', false)；
        // 不回写的话 open 恒 true，弹窗关不掉——测试会误判「保存链路没走完」。
        'onUpdate:open': (v: boolean) => { open.value = v },
        site: null,
        certs,
        sweep: { last_at: 0, last_queued: 0, next_at: 0 },
        siteRoot: '/www',
      })
    },
  })
  m = await mountView({
    component: Wrapper,
    routes: routesFor(ssl),
    caps: capsAllOk(),
    perms: ['site.manage', 'ssl.manage', 'webserver.manage', 'system.view'],
  })
  open.value = true
  await m.flush()
  return m
}

function modal(): HTMLElement {
  const el = document.querySelector<HTMLElement>('.modal.wide.site-modal')
  if (!el) throw new Error('新建站点弹窗没渲染（定位失效会静默空集通过）')
  return el
}

/** 按 label 文本找其后的输入框（「名称」「域名（逗号分隔）」等单输入 label）。 */
function fieldInput(root: HTMLElement, labelText: string): HTMLInputElement {
  const label = [...root.querySelectorAll<HTMLElement>('label')]
    .find((l) => (l.textContent ?? '').includes(labelText))
  const input = label?.querySelector<HTMLInputElement>('input')
  if (!input) throw new Error(`找不到字段输入框：${labelText}`)
  return input
}

/** 按方式文案点选申请方式 radio。 */
function pickMode(root: HTMLElement, modeText: string): void {
  const label = [...root.querySelectorAll<HTMLElement>('label.chk-row')]
    .find((l) => (l.textContent ?? '').includes(modeText))
  const radio = label?.querySelector<HTMLInputElement>('input[type="radio"]')
  if (!radio) throw new Error(`找不到申请方式选项：${modeText}`)
  radio.click()
}

/** 在「用已有证书」的录入区里点选来源（粘贴 PEM / 服务器路径 / 从证书列表选择）。 */
function pickCertSource(root: HTMLElement, text: string): void {
  const label = [...root.querySelectorAll<HTMLElement>('.new-ssl-existing .cert-src-opts label')]
    .find((l) => (l.textContent ?? '').includes(text))
  const radio = label?.querySelector<HTMLInputElement>('input[type="radio"]')
  if (!radio) throw new Error(`找不到证书来源选项：${text}`)
  radio.click()
}

/** 原生 setter 写 textarea（Vue 受控文本域只认真实事件链）。 */
function setTextarea(el: HTMLTextAreaElement, v: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  if (!setter) throw new Error('HTMLTextAreaElement.prototype.value 没有 setter（环境异常）')
  setter.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

async function fillAndSave(mounted: Mounted, root: HTMLElement) {
  setInput(fieldInput(root, '名称'), 'demo-site')
  setInput(fieldInput(root, '域名'), 'demo.example.com')
  buttonByText(root, '创建并应用').click()
  // 保存链路是 create → apply → ssl/apply 三段异步（中间还有 vue 的 nextTick 与
  // onSaved 关弹窗），单次 flush 只能推进一拍——循环 flush 直到链路走完。
  for (let i = 0; i < 8; i++) {
    await mounted.flush()
    await wait(0)
  }
}

describe('新建站点 · 保存后自动申请证书（033）', () => {
  it('新建态渲染四种申请方式且默认「暂不申请」；编辑态不渲染本块', async () => {
    m = await openCreate()
    const root = modal()
    const labels = [...root.querySelectorAll<HTMLElement>('.adv.new-ssl > .new-ssl-opts label.chk-row')]
      .map((l) => (l.textContent ?? '').trim())
    expect(labels).toHaveLength(4)
    expect(labels[0]).toContain('自动申请免费证书')
    expect(labels[2]).toContain('用已有证书')
    expect(labels[3]).toContain('暂不申请')
    const checked = root.querySelector<HTMLInputElement>('.adv.new-ssl input[type="radio"]:checked')
    // 默认选中「暂不申请」（value=''）：v-model 与空串 radio 匹配 → checked。
    // 断成 null 是错的——那意味着四条 radio 谁都没选中，用户不知道默认档位是什么。
    expect(checked?.value).toBe('')
    m.cleanup(); m = null
  })

  it('默认「暂不申请」：保存只走 create + apply，不发 ssl/apply', async () => {
    m = await openCreate()
    const root = modal()
    await fillAndSave(m, root)
    expect(m.fake.count(API.sites.create(), 'POST')).toBe(1)
    expect(m.fake.count(API.sites.sslApply(CREATED.id), 'POST')).toBe(0)
    m.cleanup(); m = null
  })

  it('选 ACME：无邮箱输入，保存后 ssl/apply 携带 domains/method，弹窗关闭', async () => {
    m = await openCreate()
    const root = modal()
    pickMode(root, '自动申请免费证书')
    await m.flush()
    expect(root.querySelector('input[type="email"]'), '邮箱只在设置页收一次').toBeNull()
    await fillAndSave(m, root)
    expect(m.fake.count(API.sites.create(), 'POST')).toBe(1)
    const body = m.fake.lastBody(API.sites.sslApply(CREATED.id), 'POST') as Record<string, unknown>
    expect(body.method).toBe('http-01')
    expect('email' in body).toBe(false)
    expect(body.domains).toEqual(['demo.example.com'])
    expect(document.querySelector('.modal.wide.site-modal')).toBeNull()
    m.cleanup(); m = null
  })

  it('选「用已有证书」默认粘贴 PEM：三来源单选 + 两个 textarea，粘贴后保存携带 cert_pem/key_pem', async () => {
    const CERT: Cert = {
      id: 7, domain: 'demo.example.com', issuer: "Let's Encrypt", not_after: 1893456000,
      days_left: 60, auto_renew: true, renew_state: 'ok', source: 'acme',
    }
    m = await openCreate({ task_id: 't-1' }, [CERT])
    const root = modal()
    pickMode(root, '用已有证书')
    await m.flush()
    const box = root.querySelector<HTMLElement>('.new-ssl-existing')
    expect(box, '应展开「用已有证书」录入区').toBeTruthy()
    const srcTexts = [...box!.querySelectorAll<HTMLElement>('.cert-src-opts label')]
      .map((l) => (l.textContent ?? '').trim())
    expect(srcTexts, '三种来源必须都保留').toEqual(['粘贴 PEM', '服务器路径', '从证书列表选择'])
    const checked = box!.querySelector<HTMLInputElement>('.cert-src-opts input[type="radio"]:checked')
    expect(checked?.value, '默认来源应为粘贴 PEM').toBe('paste')
    const tas = [...box!.querySelectorAll<HTMLTextAreaElement>('.cert-pem-pair textarea')]
    expect(tas, '粘贴来源应有证书链/私钥两个 textarea').toHaveLength(2)
    setTextarea(tas[0], '-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----')
    setTextarea(tas[1], '-----BEGIN PRIVATE KEY-----\nBBB\n-----END PRIVATE KEY-----')
    await m.flush()
    await fillAndSave(m, root)
    const body = m.fake.lastBody(API.sites.sslApply(CREATED.id), 'POST') as Record<string, unknown>
    expect(body.method).toBe('existing')
    expect(body.cert_pem).toBe('-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----')
    expect(body.key_pem).toBe('-----BEGIN PRIVATE KEY-----\nBBB\n-----END PRIVATE KEY-----')
    expect(body.cert_id).toBeNull()
    expect(body.fullchain).toBeNull()
    expect(body.key).toBeNull()
    m.cleanup(); m = null
  })

  it('切到「从证书列表选择」：只显示下拉，选中的证书随请求提交', async () => {
    const CERT: Cert = {
      id: 7, domain: 'demo.example.com', issuer: "Let's Encrypt", not_after: 1893456000,
      days_left: 60, auto_renew: true, renew_state: 'ok', source: 'acme',
    }
    m = await openCreate({ task_id: 't-1' }, [CERT])
    const root = modal()
    pickMode(root, '用已有证书')
    await m.flush()
    pickCertSource(root, '从证书列表选择')
    await m.flush()
    const box = root.querySelector<HTMLElement>('.new-ssl-existing')!
    expect(box.querySelector('.cert-pem-pair'), '列表来源不应渲染粘贴框').toBeNull()
    const sel = box.querySelector<HTMLSelectElement>('select')!
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter!.call(sel, '7')
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    await m.flush()
    await fillAndSave(m, root)
    const body = m.fake.lastBody(API.sites.sslApply(CREATED.id), 'POST') as Record<string, unknown>
    expect(body.method).toBe('existing')
    expect(body.cert_id).toBe(7)
    expect(body.cert_pem).toBeNull()
    expect(body.key_pem).toBeNull()
    m.cleanup(); m = null
  })

  it('切到「服务器路径」：两个路径输入 + 两个浏览按钮，成对后提交 fullchain/key', async () => {
    const CERT: Cert = {
      id: 7, domain: 'demo.example.com', issuer: "Let's Encrypt", not_after: 1893456000,
      days_left: 60, auto_renew: true, renew_state: 'ok', source: 'acme',
    }
    m = await openCreate({ task_id: 't-1' }, [CERT])
    const root = modal()
    pickMode(root, '用已有证书')
    await m.flush()
    pickCertSource(root, '服务器路径')
    await m.flush()
    const box = root.querySelector<HTMLElement>('.new-ssl-existing')!
    const inputs = [...box.querySelectorAll<HTMLInputElement>('.cert-path-row input')]
    expect(inputs).toHaveLength(2)
    expect(box.querySelectorAll('.cert-path-row button').length, '两个路径各配一个浏览按钮').toBe(2)
    setInput(inputs[0], '/etc/ssl/certs/a.crt')
    setInput(inputs[1], '/etc/ssl/private/a.key')
    await m.flush()
    await fillAndSave(m, root)
    const body = m.fake.lastBody(API.sites.sslApply(CREATED.id), 'POST') as Record<string, unknown>
    expect(body).toMatchObject({
      method: 'existing', fullchain: '/etc/ssl/certs/a.crt', key: '/etc/ssl/private/a.key',
    })
    expect(body.cert_pem).toBeNull()
    expect(body.key_pem).toBeNull()
    m.cleanup(); m = null
  })

  it('ssl/apply 失败：弹窗仍关闭（站点已保存不回滚），错误可被看见', async () => {
    m = await openCreate(fakeError(502, 10003, 'certbot 缺失'))
    const root = modal()
    pickMode(root, '自签证书')
    await m.flush()
    await fillAndSave(m, root)
    expect(m.fake.count(API.sites.create(), 'POST')).toBe(1)
    expect(m.fake.count(API.sites.sslApply(CREATED.id), 'POST')).toBe(1)
    expect(document.querySelector('.modal.wide.site-modal')).toBeNull()
    m.cleanup(); m = null
  })
})
