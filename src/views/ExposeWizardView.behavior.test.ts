// @vitest-environment jsdom
/**
 * 公网暴露向导的**可观察行为**——真挂载测试。
 *
 * 取代 `ExposeWizardView.test.ts` 里除「端点来源」以外的全部源码文本断言。
 * 那一页是全项目唯一能把 root 面板挂到公网的界面，旧断言只证明"代码这么写"：
 * 把按钮直接绑 `doApply`、把 `RiskBanner` 塞进 `v-if="rows.length"`、把失败原因
 * 只写进 toast——源码断言可以照绿，用户却已经站在裸奔的面板前了。
 *
 * 夹具纪律：
 * - 路由 key 一律 `API.*()`，不写 `/api/v1` 字面量（契约门禁会扫 *.test.ts）。
 * - 每个用例末尾 `assertClean()`：组件偷偷多发一个请求也必须响亮失败，
 *   否则"未登记请求悄悄返回空 → 渲染空 → 断言看不见"会成片假绿。
 * - 输入框走原生 setter + `input` 事件（Vue 受控输入），radio 走 `checked` + `change`。
 * - `ConfirmDialog` 用 `Teleport to="body"`，确认框要去 `document.body` 找，
 *   不是 `m.host`；按 `.modal-title` 精确定位，避免两个确认框串台。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { CAP, type ExposeStatus } from '@/api/types'
import { mountView, capsAllOk, type Mounted } from '@/test/mount'
import { fakeError, type FakeRoute } from '@/test/apiFake'
import ExposeWizardView from '@/views/ExposeWizardView.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

/** 状态夹具：默认"未暴露、脚本已装、能力位支持"。 */
function status(over: Partial<ExposeStatus> = {}): ExposeStatus {
  return {
    exposed: false, tls: false, script_installed: true,
    supported: true, unsupported_reason: null, ...over,
  }
}

/** 只登记 status；写端点由各用例按需补。 */
const CERT_ROWS = [{
  id: 7, domain: 'panel.example.com', issuer: 'ACME (certbot)',
  not_after: null, days_left: null, auto_renew: true, source: 'acme',
}]

function routesFor(s: ExposeStatus = status()): Record<string, FakeRoute> {
  return {
    [API.system.expose.status()]: s,
    // 切到 custom 档时组件会懒加载证书列表；登记成一贯可用的空/非空数据，
    // 免得「未登记请求悄悄返回空」把下拉分支变成恒绿。
    [API.certs.list()]: CERT_ROWS,
  }
}

const APPLY_OK = { domain: 'panel.example.com', output: 'STEP1 nginx ok\nSTEP2 firewall ok' }
/** 自动申请证书档：后端提交异步任务，响应不再带脚本 stdout。 */
const APPLY_TASK_OK = { domain: 'panel.example.com', output: '', mode: 'task', task_id: 42 }
const REMOVE_OK = { output: 'removed /etc/nginx/conf.d/forkpanel-public-access.conf' }
const APPLY_ERR = 'expose-public.sh: nginx 配置校验失败（第 3 行）'
const REMOVE_ERR = '撤销失败：nginx 反代配置不存在'

// ── DOM 定位：定位失效必须抛，不能让空集静默通过 ──

function button(mounted: Mounted, text: string): HTMLButtonElement {
  const b = [...mounted.host.querySelectorAll<HTMLButtonElement>('button')]
    .find((x) => x.textContent?.trim() === text)
  if (!b) throw new Error(`页面里找不到按钮「${text}」（定位失效会静默空集通过）`)
  return b
}

function dialog(title: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('.mask')]
    .find((mask) => mask.querySelector('.modal-title')?.textContent?.trim() === title) ?? null
}

function confirmButton(mask: HTMLElement): HTMLButtonElement {
  const b = mask.querySelector<HTMLButtonElement>('.modal-actions .btn-danger')
  if (!b) throw new Error('确认框里找不到 .btn-danger 确认按钮')
  return b
}

/** Vue 受控输入：必须用原型上的原生 setter 派发事件，直接赋 value 不会触发 v-model。 */
function setNative(el: HTMLInputElement | HTMLTextAreaElement, value: string, evt = 'input') {
  const proto = el instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event(evt, { bubbles: true }))
}

function applyForm(mounted: Mounted) {
  const domain = mounted.host.querySelector<HTMLInputElement>('input[placeholder="panel.example.com"]')
  const allow = mounted.host.querySelector<HTMLTextAreaElement>('textarea')
  if (!domain || !allow) throw new Error('未暴露态表单里找不到域名 / 网段输入框')
  setNative(domain, 'panel.example.com')
  setNative(allow, '203.0.113.10\n198.51.100.0/24')
  // 默认「自动申请证书」档需要邮箱；非 acme 档该输入框不渲染，找不到就跳过。
  const email = mounted.host.querySelector<HTMLInputElement>('input[placeholder="admin@example.com"]')
  if (email) setNative(email, 'admin@example.com')
}

function chooseTls(mounted: Mounted, value: string) {
  const radio = mounted.host.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)
  if (!radio) throw new Error(`找不到 TLS 单选项 ${value}`)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set?.call(radio, true)
  radio.dispatchEvent(new Event('change', { bubbles: true }))
}

function certInput(mounted: Mounted, placeholder: string): HTMLInputElement {
  const el = mounted.host.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)
  if (!el) throw new Error(`custom 模式下找不到证书输入框 ${placeholder}`)
  return el
}

function outputPre(mounted: Mounted): HTMLElement {
  const el = mounted.host.querySelector<HTMLElement>('pre.output')
  if (!el) throw new Error('页面里没有 <pre class="output">（脚本输出没落地）')
  return el
}

// ── 1. 二次确认 ──

describe('二次确认：按钮只开确认框，确认才提交', () => {
  it('点「开启公网访问」只打开确认框，不发 apply；摘要带上域名与网段', async () => {
    m = await mountView({ component: ExposeWizardView, routes: routesFor() })
    applyForm(m)
    button(m, '开启公网访问').click()
    await m.flush()

    const mask = dialog('确认开启公网访问')
    expect(mask, '必须出现危险确认框').not.toBeNull()
    expect(mask!.querySelector('.modal-lead')?.textContent).toContain('panel.example.com')
    expect(mask!.querySelector('.modal-lead')?.textContent).toContain('203.0.113.10')
    expect(m.fake.count(API.system.expose.apply(), 'POST'), '点按钮本身绝不许提交').toBe(0)
  })

  // F-18：摘要的协议必须跟着 TLS 选项走。此前恒写 https://，与「不启用 HTTPS」
  // 自相矛盾——用户会以为传输已加密，实际是明文 HTTP 挂公网。
  it('不启用 HTTPS：摘要写 http:// 并给出明文风险提示', async () => {
    m = await mountView({ component: ExposeWizardView, routes: routesFor() })
    applyForm(m)
    chooseTls(m, 'none')
    await m.flush()
    button(m, '开启公网访问').click()
    await m.flush()

    const detail = dialog('确认开启公网访问')!.querySelector('.modal-lead')?.textContent ?? ''
    expect(detail).toContain('http://panel.example.com')
    expect(detail, '不启用 TLS 时不许再宣称 https').not.toContain('https://')
    expect(detail).toContain('未启用 HTTPS：账号口令与会话 Cookie 将明文传输')
  })

  it('自签证书：摘要写 https:// 且不带明文警告', async () => {
    m = await mountView({ component: ExposeWizardView, routes: routesFor() })
    applyForm(m)
    chooseTls(m, 'self_signed')
    button(m, '开启公网访问').click()
    await m.flush()

    const detail = dialog('确认开启公网访问')!.querySelector('.modal-lead')?.textContent ?? ''
    expect(detail).toContain('https://panel.example.com')
    expect(detail).not.toContain('http://')
    expect(detail).not.toContain('明文传输')
  })

  it('已有证书：摘要同样写 https://（不是只有自签档才加密）', async () => {
    m = await mountView({ component: ExposeWizardView, routes: routesFor() })
    applyForm(m)
    chooseTls(m, 'custom')
    await m.flush()
    setNative(certInput(m, '/etc/ssl/certs/panel.fullchain.pem'), '/etc/ssl/certs/panel.fullchain.pem')
    setNative(certInput(m, '/etc/ssl/private/panel.key'), '/etc/ssl/private/panel.key')
    button(m, '开启公网访问').click()
    await m.flush()

    const detail = dialog('确认开启公网访问')!.querySelector('.modal-lead')?.textContent ?? ''
    expect(detail).toContain('https://panel.example.com')
    expect(detail).not.toContain('http://')
  })

  it('点确认框的「确认执行」才 POST apply，请求体与表单一致，成功输出落进 <pre>', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: { ...routesFor(), [API.system.expose.apply()]: APPLY_OK },
    })
    applyForm(m)
    button(m, '开启公网访问').click()
    await m.flush()
    confirmButton(dialog('确认开启公网访问')!).click()
    await m.flush()

    expect(m.fake.count(API.system.expose.apply(), 'POST')).toBe(1)
    // 五档显式下发：后端会拒绝「一档都不给」，不再让脚本默认值替用户做决定。
    expect(m.fake.lastBody(API.system.expose.apply(), 'POST')).toEqual({
      domain: 'panel.example.com',
      allow: ['203.0.113.10', '198.51.100.0/24'],
      self_signed: false,
      fullchain: null,
      key: null,
      no_firewall: false,
      no_tls: false,
      acme: true,
      email: 'admin@example.com',
      cert_id: null,
    })
    expect(outputPre(m).textContent).toContain('STEP1 nginx ok')
    expect(m.host.textContent).toContain('已在 panel.example.com 开启公网访问')
  })

  it('撤销同理：按钮只开确认框，确认才 POST remove', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: {
        ...routesFor(status({ exposed: true, tls: true })),
        [API.system.expose.remove()]: REMOVE_OK,
      },
    })
    button(m, '撤销公网访问').click()
    await m.flush()
    expect(dialog('确认撤销公网访问')).not.toBeNull()
    expect(m.fake.count(API.system.expose.remove(), 'POST')).toBe(0)

    confirmButton(dialog('确认撤销公网访问')!).click()
    await m.flush()
    expect(m.fake.count(API.system.expose.remove(), 'POST')).toBe(1)
    expect(outputPre(m).textContent).toContain('removed /etc/nginx/conf.d')
  })

  it('无 system.manage 时按钮置灰，点了也不打开确认框', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: routesFor(),
      perms: ['system.view'],
    })
    const b = button(m, '开启公网访问')
    expect(b.disabled).toBe(true)
    expect(b.title).toBe('无 system.manage 权限')
    b.click()
    await m.flush()
    expect(dialog('确认开启公网访问')).toBeNull()
    expect(m.fake.count(API.system.expose.apply(), 'POST')).toBe(0)
  })
})

// ── 2. 能力位不支持 ──

describe('能力不支持：说明原因，而非静默置灰', () => {
  it('能力位与 status 都不支持 → EmptyState 且 reason 是中文映射', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: routesFor(status({ supported: false, unsupported_reason: 'non_root' })),
      caps: capsAllOk({ [CAP.EXPOSE_MANAGE]: { supported: false, reason: 'non_root' } }),
    })
    expect(m.host.querySelector('.empty .title')?.textContent).toBe('当前环境不支持公网暴露向导')
    expect(m.host.querySelector('.empty .reason')?.textContent).toContain('面板未以 root 运行')
    expect([...m.host.querySelectorAll('button')].some((b) => b.textContent?.trim() === '开启公网访问'))
      .toBe(false)
  })

  it('status.supported=true 时能力位尚未加载完也放行进页面（加载态兜底真的生效）', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: routesFor(),
      caps: capsAllOk({ [CAP.EXPOSE_MANAGE]: { supported: false, reason: 'non_root' } }),
    })
    expect(m.host.querySelector('.empty'), '能力位还没到不许闪一个"不支持"').toBeNull()
    expect(m.host.textContent).toContain('仅本机可访问')
    expect(button(m, '开启公网访问').disabled, '能看但还不能改').toBe(true)
  })
})

// ── 3. 脚本输出 ──

describe('脚本输出：失败时是唯一线索', () => {
  it('apply 失败 → 后端中文原文写进 <pre>，标题「开启失败」，顶部 error 清空', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: { ...routesFor(), [API.system.expose.apply()]: fakeError(500, 10901, APPLY_ERR) },
    })
    applyForm(m)
    button(m, '开启公网访问').click()
    await m.flush()
    confirmButton(dialog('确认开启公网访问')!).click()
    await m.flush()

    expect(outputPre(m).textContent).toContain(APPLY_ERR)
    expect(m.host.textContent).toContain('开启失败')
    expect(m.host.querySelector('.err'), '原因只留在 <pre>，不再重复堆顶部横幅').toBeNull()
  })

  it('remove 失败同口径写进 <pre>，标题「撤销失败」', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: {
        ...routesFor(status({ exposed: true })),
        [API.system.expose.remove()]: fakeError(500, 10901, REMOVE_ERR),
      },
    })
    button(m, '撤销公网访问').click()
    await m.flush()
    confirmButton(dialog('确认撤销公网访问')!).click()
    await m.flush()

    expect(outputPre(m).textContent).toContain(REMOVE_ERR)
    expect(m.host.textContent).toContain('撤销失败')
    expect(m.host.querySelector('.err')).toBeNull()
  })
})

// ── 4. 状态未知 ──

describe('状态未知不得伪装成「仅本机可访问」', () => {
  it('status 读取失败 → 显示「状态未知」，不显示确定态结论，也不渲染向导表单', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: { [API.system.expose.status()]: fakeError(500, 10901, 'status 读取失败') },
    })
    expect(m.host.textContent).toContain('状态未知')
    expect(m.host.textContent).not.toContain('仅本机可访问')
    expect(m.host.querySelector('input[placeholder="panel.example.com"]'), '未知态不许给表单').toBeNull()
  })

  it('阳性对照：status 正常且未暴露时确实显示「仅本机可访问」并渲染表单', async () => {
    m = await mountView({ component: ExposeWizardView, routes: routesFor() })
    expect(m.host.textContent).toContain('仅本机可访问')
    expect(m.host.querySelector('input[placeholder="panel.example.com"]')).not.toBeNull()
  })
})

// ── 5. 证书成对 ──

describe('证书成对（只给一个会静默回退成自签）', () => {
  it('custom 模式只填一个 → 拦下，不发 apply，不打开确认框', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: { ...routesFor(), [API.system.expose.apply()]: APPLY_OK },
    })
    chooseTls(m, 'custom')
    await m.flush()
    applyForm(m)
    setNative(certInput(m, '/etc/ssl/certs/panel.fullchain.pem'), '/etc/ssl/certs/panel.fullchain.pem')
    button(m, '开启公网访问').click()
    await m.flush()

    expect(m.host.querySelector('.field-err')?.textContent).toContain('证书链与私钥必须成对填写')
    expect(m.fake.count(API.system.expose.apply(), 'POST')).toBe(0)
    expect(dialog('确认开启公网访问')).toBeNull()
  })

  it('custom 填齐 → 请求体带 fullchain / key，且 self_signed 为 false', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: { ...routesFor(), [API.system.expose.apply()]: APPLY_OK },
    })
    chooseTls(m, 'custom')
    await m.flush()
    applyForm(m)
    setNative(certInput(m, '/etc/ssl/certs/panel.fullchain.pem'), '/etc/ssl/certs/panel.fullchain.pem')
    setNative(certInput(m, '/etc/ssl/private/panel.key'), '/etc/ssl/private/panel.key')
    button(m, '开启公网访问').click()
    await m.flush()
    expect(dialog('确认开启公网访问'), '两个都给了才放行到确认框').not.toBeNull()
    confirmButton(dialog('确认开启公网访问')!).click()
    await m.flush()

    expect(m.fake.lastBody(API.system.expose.apply(), 'POST')).toMatchObject({
      fullchain: '/etc/ssl/certs/panel.fullchain.pem',
      key: '/etc/ssl/private/panel.key',
      self_signed: false,
    })
  })
})


// ── 6. 一次开启全自动（异步任务） ──

describe('自动申请证书：一次点开启，进度可见且不假报成功', () => {
  it('默认档就是自动申请证书，摘要写 https:// 并点明一次完成', async () => {
    m = await mountView({ component: ExposeWizardView, routes: routesFor() })
    const radio = m.host.querySelector<HTMLInputElement>('input[type="radio"][value="acme"]')
    expect(radio?.checked, '安全页默认必须是可信 HTTPS，不能默认明文').toBe(true)
    applyForm(m)
    button(m, '开启公网访问').click()
    await m.flush()

    const detail = dialog('确认开启公网访问')!.querySelector('.modal-lead')?.textContent ?? ''
    expect(detail).toContain('https://panel.example.com')
    expect(detail).toContain('自动申请 CA 可信证书')
    expect(detail).toContain('一次完成反代安装、CA 证书签发与自动续期登记')
    expect(detail).not.toContain('http://')
  })

  it('邮箱为空 → 拦下，不发 apply，也不打开确认框', async () => {
    m = await mountView({ component: ExposeWizardView, routes: routesFor() })
    const domain = m.host.querySelector<HTMLInputElement>('input[placeholder="panel.example.com"]')
    const allow = m.host.querySelector<HTMLTextAreaElement>('textarea')
    if (!domain || !allow) throw new Error('夹具失效：找不到域名/网段输入框')
    setNative(domain, 'panel.example.com')
    setNative(allow, '203.0.113.10')
    button(m, '开启公网访问').click()
    await m.flush()

    expect(m.host.querySelector('.field-err')?.textContent).toContain('请填写邮箱')
    expect(m.fake.count(API.system.expose.apply(), 'POST')).toBe(0)
    expect(dialog('确认开启公网访问')).toBeNull()
  })

  it('返回 task_id → 显示任务进度，不 toast 成功、不重拉状态', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: { ...routesFor(), [API.system.expose.apply()]: APPLY_TASK_OK },
    })
    applyForm(m)
    button(m, '开启公网访问').click()
    await m.flush()
    confirmButton(dialog('确认开启公网访问')!).click()
    await m.flush()

    expect(m.fake.count(API.system.expose.apply(), 'POST')).toBe(1)
    expect(m.host.textContent).toContain('任务进度')
    expect(m.host.textContent).toContain('任务已提交，等待执行')
    expect(m.host.textContent, '异步档不许假报成功').not.toContain('已在 panel.example.com 开启公网访问')
    // 异步档提交后不 load()：mount 时那一次 status 之外不该有第二次。
    expect(m.fake.count(API.system.expose.status(), 'GET')).toBe(1)
    expect(button(m, '开启公网访问').disabled, '任务没结束前不许重复提交').toBe(true)
  })

  it('能力位无 certbot → acme 置灰、默认回退自签，并给出可复制的安装指引', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: routesFor(),
      caps: capsAllOk({ [CAP.SSL_ACME]: { supported: false, reason: 'certbot_missing' } }),
    })
    const acme = m.host.querySelector<HTMLInputElement>('input[type="radio"][value="acme"]')
    expect(acme?.disabled).toBe(true)
    const self = m.host.querySelector<HTMLInputElement>('input[type="radio"][value="self_signed"]')
    expect(self?.checked, '回退必须仍是加密档').toBe(true)
    expect(m.host.querySelector<HTMLInputElement>('input[type="radio"][value="none"]')?.checked).toBe(false)
    // 真机 DOM：只写「不可用」不说怎么装，用户就得自己猜命令和系统差异。
    const text = m.host.textContent ?? ''
    for (const cmd of ['当前环境未安装 certbot', 'apt install -y certbot', 'dnf install -y certbot',
                       'apk add certbot', 'systemctl restart panel']) {
      expect(text, `certbot 指引缺 ${cmd}`).toContain(cmd)
    }
    expect(m.host.querySelector('.certbot-hint'), '指引必须真的渲染出来').not.toBeNull()
  })
})

// ── 7. 「一并修」：无 TLS 假控制 / 证书列表选择 ──

describe('一并修：档位与真实行为一致', () => {
  it('不启用 HTTPS → 请求体真的带 no_tls:true（不是只改了摘要文案）', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: { ...routesFor(), [API.system.expose.apply()]: APPLY_OK },
    })
    applyForm(m)
    chooseTls(m, 'none')
    await m.flush()
    button(m, '开启公网访问').click()
    await m.flush()
    confirmButton(dialog('确认开启公网访问')!).click()
    await m.flush()

    expect(m.fake.lastBody(API.system.expose.apply(), 'POST')).toMatchObject({
      no_tls: true, acme: false, self_signed: false, fullchain: null, key: null,
    })
  })

  it('从证书列表选中 → 请求体带 cert_id，不再要求手填绝对路径', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: { ...routesFor(), [API.system.expose.apply()]: APPLY_OK },
    })
    chooseTls(m, 'custom')
    await m.flush()
    const sel = m.host.querySelector<HTMLSelectElement>('select')
    if (!sel) throw new Error('custom 档没有证书列表下拉')
    expect(sel.textContent).toContain('panel.example.com')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(sel, '7')
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    await m.flush()
    applyForm(m)
    button(m, '开启公网访问').click()
    await m.flush()
    expect(dialog('确认开启公网访问'), '选了证书就不必手填路径').not.toBeNull()
    confirmButton(dialog('确认开启公网访问')!).click()
    await m.flush()

    expect(m.fake.lastBody(API.system.expose.apply(), 'POST')).toMatchObject({
      cert_id: 7, fullchain: null, key: null, acme: false, no_tls: false,
    })
  })
})
