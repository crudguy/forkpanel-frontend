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

/** 同源 WebSocket 地址：dev 经 Vite 的 `/api` 代理，prod 同主机直连。 */
export function wsUrlFor(path: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}${path}`
}
