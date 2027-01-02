// @vitest-environment jsdom
/**
 * 公网暴露向导 - 申请流程的**可观察行为**——真挂载测试（原 behavior.test.ts 的上半）。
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
import { CAP } from '@/api/types'
import { mountView, capsAllOk, type Mounted } from '@/test/mount'
import ExposeWizardView from '@/views/ExposeWizardView.vue'
import {
  status, routesFor, APPLY_OK, APPLY_TASK_OK, APPLY_SWITCH_OK, SWITCH_PROBE_URL, REMOVE_OK,
  button, dialog, confirmButton, setNative, applyForm, applyFormWithoutAllow, chooseTls, certInput, outputPre,
} from './exposeWizardFixture'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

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
      cert_id: null,
    })
    expect(outputPre(m).textContent).toContain('STEP1 nginx ok')
    expect(m.host.textContent).toContain('已在 panel.example.com 开启公网访问')
  })

  it('来源网段选填：留空也能提交，请求体 allow 为空数组，摘要写明不限制来源', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: { ...routesFor(), [API.system.expose.apply()]: APPLY_OK },
    })
    applyFormWithoutAllow(m)
    button(m, '开启公网访问').click()
    await m.flush()

    const mask = dialog('确认开启公网访问')
    expect(mask, '留空来源网段不许拦在确认框外').not.toBeNull()
    expect(mask!.querySelector('.modal-lead')?.textContent).toContain('不限制来源')
    confirmButton(mask!).click()
    await m.flush()
    expect(m.fake.lastBody(API.system.expose.apply(), 'POST')).toMatchObject({ allow: [] })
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

  it('无需逐次填邮箱：ACME 档不渲染邮箱输入，apply 不带 email（后端读管理员邮箱）', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: { ...routesFor(), [API.system.expose.apply()]: APPLY_TASK_OK },
    })
    expect(m.host.querySelector('input[type="email"]'), '邮箱只在设置页收一次').toBeNull()
    applyForm(m)
    button(m, '开启公网访问').click()
    await m.flush()
    confirmButton(dialog('确认开启公网访问')!).click()
    await m.flush()
    const body = m.fake.lastBody(API.system.expose.apply(), 'POST') as Record<string, unknown>
    expect(body.acme).toBe(true)
    expect('email' in body).toBe(false)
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

describe('一步到位：关掉公网 IP 直连，只留域名访问', () => {
  it('已暴露态展示域名访问链接，并说明公网 IP + 端口直连已关闭', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: routesFor(status({ exposed: true, domain: 'panel.example.com', tls: true })),
    })
    const a = m.host.querySelector<HTMLAnchorElement>('a.visit-link')
    expect(a, '必须给出可点击的域名访问入口').not.toBeNull()
    expect(a!.getAttribute('href')).toBe('https://panel.example.com')
    expect(m.host.textContent).toContain('已关闭公网 IP + 端口直连')
  })

  it('无 TLS 时域名入口走 http', async () => {
    m = await mountView({
      component: ExposeWizardView,
      routes: routesFor(status({ exposed: true, domain: 'panel.example.com', tls: false })),
    })
    expect(m.host.querySelector<HTMLAnchorElement>('a.visit-link')?.getAttribute('href'))
      .toBe('http://panel.example.com')
  })
})

describe('直连模式切换：独立进程后台切换 + 自动跳转', () => {
  it('mode=switch 显示切换卡片与准确指引，不冒充「已开启」，并记住跳转目标', async () => {
    sessionStorage.clear()
    try {
      m = await mountView({
        component: ExposeWizardView,
        routes: {
          ...routesFor(),
          [API.system.expose.apply()]: APPLY_SWITCH_OK,
          // 探测新地址尚未就绪：保持等待态，不触发真实跳转（jsdom location 不可写）。
          [SWITCH_PROBE_URL]: () => { throw new Error('not ready') },
        },
      })
      applyForm(m)
      button(m, '开启公网访问').click()
      await m.flush()
      confirmButton(dialog('确认开启公网访问')!).click()
      await m.flush()

      expect(m.fake.count(API.system.expose.apply(), 'POST')).toBe(1)
      expect(m.fake.count(SWITCH_PROBE_URL, 'GET')).toBeGreaterThan(0)
      expect(m.host.textContent).toContain('正在切换为域名访问')
      expect(m.host.textContent).toContain('https://panel.example.com')
      expect(m.host.textContent).toContain('需要重新登录一次')
      expect(m.host.textContent, '切换尚未完成，不许冒充已开启').not.toContain('已在 panel.example.com 开启公网访问')
      expect(button(m, '立即打开新地址')).toBeTruthy()
      expect(sessionStorage.getItem('fp_expose_switch')).toContain('https://panel.example.com')
    } finally {
      sessionStorage.clear()
    }
  })
})
