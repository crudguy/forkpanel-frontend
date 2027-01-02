/**
 * 公网暴露向导真挂载测试的**共享夹具**。
 *
 * 为什么单独一个文件：`ExposeWizardView.behavior.test.ts` 曾达 495 行，贴着
 * TS_MAX=500 红线，多写一条测试就转红。7 个 describe 拆成 apply / guards 两份后，
 * 路由夹具与 DOM 定位 helper 必须在两边逐字同口径——否则「未登记请求悄悄返回空」
 * 那类假绿会在其中一份复活。
 *
 * ⚠ 只放**纯夹具**：可变状态 `m` 与 afterEach 留在各测试文件（每份测试各自持有，
 * 不与另一份共享，避免先跑的那份 cleanup 影响后一份）。
 */
import { API } from '@/api/endpoints'
import type { ExposeStatus } from '@/api/types'
import type { Mounted } from '@/test/mount'
import type { FakeRoute } from '@/test/apiFake'

/** 状态夹具：默认"未暴露、脚本已装、能力位支持"。 */
export function status(over: Partial<ExposeStatus> = {}): ExposeStatus {
  return {
    exposed: false, domain: null, tls: false, script_installed: true,
    supported: true, unsupported_reason: null, last_log: '', ...over,
  }
}

/** 只登记 status；写端点由各用例按需补。 */
export const CERT_ROWS = [{
  id: 7, domain: 'panel.example.com', issuer: 'ACME (certbot)',
  not_after: null, days_left: null, auto_renew: true, source: 'acme',
}]

export function routesFor(s: ExposeStatus = status()): Record<string, FakeRoute> {
  return {
    [API.system.expose.status()]: s,
    // 切到 custom 档时组件会懒加载证书列表；登记成一贯可用的空/非空数据，
    // 免得「未登记请求悄悄返回空」把下拉分支变成恒绿。
    [API.certs.list()]: CERT_ROWS,
  }
}

export const APPLY_OK = { domain: 'panel.example.com', output: 'STEP1 nginx ok\nSTEP2 firewall ok' }
/** 自动申请证书档：后端提交异步任务，响应不再带脚本 stdout。 */
export const APPLY_TASK_OK = { domain: 'panel.example.com', output: '', mode: 'task', task_id: 42 }
/** 直连模式：后端已拉起独立进程切换监听，前端应探测新地址并自动跳转。 */
export const SWITCH_PROBE_URL = 'https://panel.example.com'
export const APPLY_SWITCH_OK = {
  domain: 'panel.example.com', output: '已提交后台切换', mode: 'switch',
  redirect_url: SWITCH_PROBE_URL,
}
export const REMOVE_OK = { output: 'removed /etc/nginx/conf.d/forkpanel-public-access.conf' }
export const APPLY_ERR = 'expose-public.sh: nginx 配置校验失败（第 3 行）'
export const REMOVE_ERR = '撤销失败：nginx 反代配置不存在'

// ── DOM 定位：定位失效必须抛，不能让空集静默通过 ──

export function button(mounted: Mounted, text: string): HTMLButtonElement {
  const b = [...mounted.host.querySelectorAll<HTMLButtonElement>('button')]
    .find((x) => x.textContent?.trim() === text)
  if (!b) throw new Error(`页面里找不到按钮「${text}」（定位失效会静默空集通过）`)
  return b
}

export function dialog(title: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('.mask')]
    .find((mask) => mask.querySelector('.modal-title')?.textContent?.trim() === title) ?? null
}

export function confirmButton(mask: HTMLElement): HTMLButtonElement {
  const b = mask.querySelector<HTMLButtonElement>('.modal-actions .btn-danger')
  if (!b) throw new Error('确认框里找不到 .btn-danger 确认按钮')
  return b
}

/** Vue 受控输入：必须用原型上的原生 setter 派发事件，直接赋 value 不会触发 v-model。 */
export function setNative(el: HTMLInputElement | HTMLTextAreaElement, value: string, evt = 'input') {
  const proto = el instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event(evt, { bubbles: true }))
}

export function applyForm(mounted: Mounted) {
  const domain = mounted.host.querySelector<HTMLInputElement>('input[placeholder="panel.example.com"]')
  const allow = mounted.host.querySelector<HTMLTextAreaElement>('textarea')
  if (!domain || !allow) throw new Error('未暴露态表单里找不到域名 / 网段输入框')
  setNative(domain, 'panel.example.com')
  setNative(allow, '203.0.113.10\n198.51.100.0/24')
}

/** 只填域名、来源网段留空（选填：留空 = 不限制来源）。 */
export function applyFormWithoutAllow(mounted: Mounted) {
  const domain = mounted.host.querySelector<HTMLInputElement>('input[placeholder="panel.example.com"]')
  if (!domain) throw new Error('未暴露态表单里找不到域名输入框')
  setNative(domain, 'panel.example.com')
}

export function chooseTls(mounted: Mounted, value: string) {
  const radio = mounted.host.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)
  if (!radio) throw new Error(`找不到 TLS 单选项 ${value}`)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set?.call(radio, true)
  radio.dispatchEvent(new Event('change', { bubbles: true }))
}

export function certInput(mounted: Mounted, placeholder: string): HTMLInputElement {
  const el = mounted.host.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)
  if (!el) throw new Error(`custom 模式下找不到证书输入框 ${placeholder}`)
  return el
}

export function outputPre(mounted: Mounted): HTMLElement {
  const el = mounted.host.querySelector<HTMLElement>('pre.output')
  if (!el) throw new Error('页面里没有 <pre class="output">（脚本输出没落地）')
  return el
}
