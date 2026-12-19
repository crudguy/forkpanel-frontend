// @vitest-environment jsdom
/**
 * 公网暴露向导 - 降级与校验守卫的**可观察行为**——真挂载测试（原 behavior.test.ts 的下半）。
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
import { fakeError } from '@/test/apiFake'
import ExposeWizardView from '@/views/ExposeWizardView.vue'
import {
  status, routesFor, APPLY_OK, APPLY_ERR, REMOVE_OK, REMOVE_ERR,
  button, dialog, confirmButton, setNative, applyForm, chooseTls, certInput, outputPre,
} from './exposeWizardFixture'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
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

