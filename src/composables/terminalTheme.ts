/**
 * xterm 外观与终端 WS 地址的**单一来源**。
 *
 * 为什么抽出来：内置终端页（`views/TerminalView.vue`，多页签宿主 shell）与
 * 容器 exec 抽屉（`components/containers/ContainerExecDialog.vue`，单会话
 * `docker exec -i -t`）是两个入口、同一条后端 PTY 管线。配色与地址各写一份
 * 必然漂移——用户会看到「同一个面板里两个终端两种底色」。
 *
 * ⚠ 终端恒深色：不跟随明暗主题。配色的真值在 `main.css` 的 `--term-*` token
 *    （容器底色与 xterm 画布必须同源，否则画布边缘会露出一条浅色缝）。
 */

/** 等宽字体栈：与 main.css 的 `--mono` 保持同一族，避免终端里字符宽度跳变。 */
export const XTERM_FONT_FAMILY = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

/** xterm 配色：读 CSS 变量，读不到（非浏览器/被裁样式）时退回同一组值。 */
export function termTheme() {
  const cs = getComputedStyle(document.documentElement)
  const pick = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback
  return {
    background: pick('--term-bg', '#0d1117'),
    foreground: pick('--term-fg', '#e6edf3'),
    cursor: pick('--term-fg', '#e6edf3'),
  }
}

/**
 * 本次 HTML 响应的一次性 style nonce（后端 security_headers 注入到 `<html data-csp-nonce>`）。
 *
 * 为什么需要：终端 CSP 是 `style-src 'self'`（无 unsafe-inline），而 xterm 5.x 的 DOM
 * renderer 靠 `document.createElement('style')` 动态注入光标 / ANSI 颜色 / 字体样式，
 * 无 nonce 会被浏览器整块拒绝（实测 style 元素 `sheet === null`），表现为终端
 * 「没光标、没颜色」。后端逐响应下发 nonce，这里读出来给 xterm 的 style 元素挂上。
 * 读不到（dev vite 直连 / 老页面）时返回空串——此时不挂 nonce，行为与修复前一致，
 * 不会把无效 nonce 写进元素反而触发 CSP 报错。
 */
export function styleNonce(): string {
  if (typeof document === 'undefined') return ''
  return document.documentElement.getAttribute('data-csp-nonce') ?? ''
}

/**
 * 给 xterm 用的 Document 代理：拦截 `createElement('style')`，把本次 nonce 挂上去。
 *
 * 为什么用 documentOverride 而不是改 xterm：xterm 5.5 无 nonce 选项（源码零命中），
 * 但它支持 `documentOverride`，且 Terminal.ts 用 `instanceof Document` 校验——Proxy
 * 包装真实 document 能通过校验，createElement 用 Reflect.apply 以真实 document 为
 * this 调用，避免原生方法对 Proxy 接收者报错。其余 DOM 操作全部透传，行为不变。
 */
export function xtermDocument(): Document {
  if (typeof document === 'undefined') return document
  const nonce = styleNonce()
  if (!nonce) return document                 // 无 nonce：直接用真 document，零副作用
  // 关键：原生 DOM 方法被 Proxy 作为 this 调用会抛 Illegal invocation（xterm.open
  // 里就踩到了 createDocumentFragment 等）。故所有函数属性都以真实 document 为 this
  // 包装一层，只有 createElement 需要额外给 style 挂 nonce。
  const cache = new Map<PropertyKey, unknown>()
  return new Proxy(document, {
    get(target, prop) {
      if (prop === 'createElement') {
        return (...args: Parameters<Document['createElement']>) => {
          const el = Reflect.apply(target.createElement, target, args)
          if (String(args[0]).toLowerCase() === 'style') el.setAttribute('nonce', nonce)
          return el
        }
      }
      const value = Reflect.get(target, prop)
      if (typeof value !== 'function') return value
      // 函数以真实 document 为 this，保证原生方法不报 Illegal invocation；缓存避免
      // 每次读取都新建函数（xterm 会对某些方法做引用比较）。
      if (!cache.has(prop)) {
        cache.set(prop, (...args: unknown[]) => Reflect.apply(value, target, args))
      }
      return cache.get(prop)
    },
  })
}

/**
 * 给动态创建的 <style> / <script> 之外的元素挂 nonce（setAttribute 版）。
 *
 * 与 `xtermDocument()` 的区分：
 * - `xtermDocument()` 只拦截 `document.createElement('style')`（xterm 专用）；
 * - 本函数是通用工具，任何动态生成的元素（含 textarea、div、span）都可用。
 *
 * 用途：严格 CSP 下，JS 动态改 `el.style.X = Y`（属性式内联）会被
 * `style-src 'self'` 拒绝（nonce 只对 <style> / <link rel=style> 有效，
 * 管不到 CSSOM 与属性式 style）。想保留 JS 动态改样式，必须改用
 * `setAttribute('style', ...)` 并把本次 nonce 挂上——浏览器才会按
 * style-src 的 nonce 放行。
 *
 * 读不到 nonce（dev vite 直连 / 老页面）时返回原 element 不做事，行为与
 * 修复前一致（dev 下 CSP 不拦，发行下必然有 nonce）。
 *
 * @returns 同一个 element（便于链式调用）
 */
export function withNonce(el: HTMLElement): HTMLElement {
  const n = styleNonce()
  if (n) el.setAttribute('nonce', n)
  return el
}

/** 同源 WebSocket 地址：dev 经 Vite 的 `/api` 代理，prod 同主机直连。 */
export function wsUrlFor(path: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}${path}`
}
