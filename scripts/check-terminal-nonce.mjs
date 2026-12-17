#!/usr/bin/env node
/**
 * 终端 CSP nonce 接线守卫。
 *
 * 为什么需要：后端 CSP 把样式拆成 `style-src-elem 'self' 'nonce-...'`（<style> /
 * <link rel=stylesheet> 只认 nonce，xterm DOM renderer 动态注入的 <style> 没
 * nonce 就会「没光标、没 ANSI 颜色」）+ `style-src-attr 'unsafe-inline'`（属性式
 * 内联样式放行）+ 老浏览器回退 `style-src 'self' 'unsafe-inline'`（不带 nonce）。
 * 这条链路横跨前后端、两个终端组件，少接任何一处都表现为「功能又没了」，而
 * tsc / build / 单测全绿——必须有源码守卫。
 *
 * ⚠ 口径：`script-src` 保持最严 `'self'`（无 nonce、无 unsafe-inline——CSP 真正的
 * XSS 防线）；nonce 与 `'unsafe-inline'` **绝不能同处一条 style 指令**（同指令内
 * 出现 nonce 时浏览器忽略 unsafe-inline，旧版 `style-src 'self' 'unsafe-inline'
 * 'nonce-...'` 正是因此把属性样式全拦掉）。
 *
 * 判据（全部指向被检查的那份文件，断言前剔注释）：
 *   ① 后端 middleware.rs：csp_header_value 含 style-src-elem 'nonce-{nonce}'、
 *      style-src-attr 'unsafe-inline'、回退 style-src 'self' 'unsafe-inline'（无 nonce）；
 *      script-src 静态且**绝不**出现 unsafe-inline / nonce；HTML 注入函数存在
 *   ② terminalTheme.ts：styleNonce 读 data-csp-nonce；xtermDocument 用
 *      Proxy + setAttribute('nonce')
 *   ③ TerminalView.vue / ContainerExecDialog.vue 各恰好一处
 *      documentOverride: xtermDocument()
 *
 * ⚠ 先做活性自检：锚点找不到时抓到空集，「未覆盖 = 通过」会恒绿。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backendRootOrExit } from './backend-root.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
// 后端仓位置随 CI checkout 布局变化，不写死兄弟目录；探测不到即判红。
const BE = backendRootOrExit('终端 CSP nonce 守卫')
const read = (base, rel) => readFileSync(join(base, rel), 'utf8')
const fe = (rel) => read(ROOT, rel)
const be = (rel) => read(BE, rel)
const errors = []

function stripComments(s) {
  const out = []
  let i = 0
  let state = null
  while (i < s.length) {
    const c = s[i]
    if (state === null) {
      if (s.startsWith('//', i)) { state = 'line'; i += 2; out.push(' '); continue }
      if (s.startsWith('/*', i)) { state = 'block'; i += 2; out.push(' '); continue }
      if (s.startsWith('<!--', i)) { state = 'html'; i += 4; out.push(' '); continue }
      if (c === "'" || c === '"' || c === '`') { state = c; out.push(c); i += 1; continue }
      out.push(c); i += 1
    } else if (state === 'line') {
      if (c === '\n') { state = null; out.push(c) } else out.push(' ')
      i += 1
    } else if (state === 'block' || state === 'html') {
      const end = state === 'block' ? '*/' : '-->'
      if (s.startsWith(end, i)) { state = null; i += end.length; continue }
      out.push(c === '\n' ? '\n' : ' '); i += 1
    } else {
      out.push(c)
      if (c === '\\') { if (i + 1 < s.length) { out.push(s[i + 1]); i += 2; continue } }
      if (c === state) state = null
      i += 1
    }
  }
  return out.join('')
}

const mwFull = stripComments(be('crates/panel-api/src/middleware.rs'))
// 测试模块里会出现 "unsafe-inline" 字样（作为"不许出现"的断言文本），检查生产代码时须剔除。
const mw = mwFull.split('#[cfg(test)]')[0]
const theme = stripComments(fe('src/composables/terminalTheme.ts'))
const terminalView = stripComments(fe('src/views/TerminalView.vue'))
const execDialog = stripComments(fe('src/components/containers/ContainerExecDialog.vue'))

// ── 活性自检 ──
if (!mw.includes('pub async fn security_headers')) errors.push('哨兵失效：middleware.rs 找不到 security_headers')
if (!theme.includes('export function xtermDocument')) errors.push('哨兵失效：terminalTheme.ts 找不到 xtermDocument')
if (!terminalView.includes('new Terminal(')) errors.push('哨兵失效：TerminalView.vue 找不到 new Terminal')
if (!execDialog.includes('new Terminal(')) errors.push('哨兵失效：ContainerExecDialog.vue 找不到 new Terminal')

// ── 指令源列表提取：`name 'a' 'b';` → "'a' 'b'" ──
// 用 [;\s]+ 作为前导分隔，避免 style-src-elem / style-src-attr 被误当成 style-src。
function directiveSources(name) {
  const re = new RegExp(`(?:^|[;\\s]+)${name}((?:\\s+'[^']*')*)(?=\\s*;)`, 'g')
  const out = []
  let m
  while ((m = re.exec(mw))) out.push(m[1].trim())
  return out
}

// ① 后端：CSP 拆分（style-src-elem 只认 nonce / style-src-attr 放行属性样式 / 回退 style-src 不带 nonce）
const elemSources = directiveSources('style-src-elem')
if (!elemSources.includes("'self' 'nonce-{nonce}'")) {
  errors.push("middleware.rs 的 csp_header_value 缺 style-src-elem 'self' 'nonce-{nonce}'")
}
if (elemSources.some((s) => /unsafe-inline/.test(s))) {
  errors.push('style-src-elem 绝不允许 unsafe-inline（只能认 nonce）')
}
const attrSources = directiveSources('style-src-attr')
if (!attrSources.includes("'unsafe-inline'")) {
  errors.push("middleware.rs 缺 style-src-attr 'unsafe-inline'（属性式内联样式放行）")
}
if (attrSources.some((s) => /nonce-/.test(s))) {
  errors.push('style-src-attr 不允许 nonce（nonce 对 style 属性无效）')
}
const legacySources = directiveSources('style-src')
if (!legacySources.includes("'self' 'unsafe-inline'")) {
  errors.push("middleware.rs 的回退 style-src 必须是 'self' 'unsafe-inline'")
}
if (legacySources.some((s) => /nonce-/.test(s))) {
  errors.push('回退 style-src 绝不能带 nonce：同指令内 nonce 会让浏览器忽略 unsafe-inline')
}
const scriptSources = directiveSources('script-src')
if (scriptSources.length === 0 || scriptSources.some((s) => s !== "'self'")) {
  errors.push("script-src 必须保持静态 'self'（无 nonce、无 unsafe-inline）")
}
if (!/fn inject_nonce_into_html/.test(mw) || !/data-csp-nonce=/.test(mw)) {
  errors.push('middleware.rs 缺 inject_nonce_into_html / data-csp-nonce 注入')
}

// ② 前端工具：读 nonce + Proxy 挂到 style 元素
if (!/getAttribute\('data-csp-nonce'\)/.test(theme)) {
  errors.push('terminalTheme.ts 的 styleNonce 未读 data-csp-nonce')
}
if (!/new Proxy\(document/.test(theme)) {
  errors.push('terminalTheme.ts 的 xtermDocument 未用 Proxy document')
}
if (!/setAttribute\('nonce', nonce\)/.test(theme)) {
  errors.push('xtermDocument 未给 style 元素 setAttribute nonce')
}
if (!/createElement/.test(theme)) {
  errors.push('xtermDocument 未拦截 createElement')
}

// ③ 两个终端组件各恰好一处接线
for (const [name, code] of [['TerminalView.vue', terminalView], ['ContainerExecDialog.vue', execDialog]]) {
  const n = (code.match(/documentOverride:\s*xtermDocument\(\)/g) ?? []).length
  if (n !== 1) errors.push(`${name} 的 documentOverride: xtermDocument() 出现 ${n} 处（应恰好 1）`)
  if (!/xtermDocument/.test(code.split('\n').slice(0, 45).join('\n'))) {
    errors.push(`${name} 未在 import 区引入 xtermDocument`)
  }
}

if (errors.length) {
  for (const e of errors) console.error(`  ✗ ${e}`)
  console.error(`FAIL：终端 CSP nonce 接线守卫 ${errors.length} 项未通过`)
  process.exit(1)
}
console.log('== 终端 CSP nonce 接线守卫 ==')
console.log("  ✓ [1] 后端 CSP 拆分为 style-src-elem(nonce) / style-src-attr(unsafe-inline) / 回退 style-src（无 nonce），script-src 严格 self")
console.log('  ✓ [2] 前端读 data-csp-nonce，Proxy 给 style 元素挂 nonce')
console.log('  ✓ [3] 两个终端组件各恰好一处 documentOverride 接线')
console.log('PASS：终端 CSP nonce 链路完整')
