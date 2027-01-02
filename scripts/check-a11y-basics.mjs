/**
 * 可访问性基线守卫（2026-12-15 复盘 P1④⑤）：两条全站一致口径。
 *
 * ① 纯图标按钮（内部只有 <Icon>、无文字）必须有 aria-label——只有 title 时读屏
 *    用户拿不到按钮名，而 title 常是长解释（如 ServicesView 的「更新 X：从 v1 升到
 *    v2，升级会重启…」），念出来又长又难懂。本项目既有范式是 :aria-label 短名 +
 *    :title 长解释（见 ProcessesView），但此前只在部分页面落实，集体遗漏。
 * ② 错误条 <p class="err"> 必须有 role="alert"——读屏用户不会被动播报动态出现的
 *    错误；全仓同类大多已带，少数页面漏了。
 * ③ 模态对话框 role="dialog" 必须有 aria-modal="true"——声明为对话框却不声明模态，
 *    读屏用户不知道焦点被限制在框内、背景不可操作（TopbarMaintenance 版本面板曾漏）。
 *
 * 判据剔 HTML 注释（注释里解释历史不算用户可见）。
 *
 * 恒绿防护：
 *   [1] 扫到的 .vue 数低于阈值 → 判扫描失效；
 *   [2] 哨兵文件必须被扫到；
 *   [3] 活性自检：脚本内造「缺 aria-label 的纯图标按钮」「缺 role 的错误条」
 *      「缺 aria-modal 的 dialog」三种违规，判据必须都能识别——防正则写错恒绿。
 * 真有豁免需求走 ALLOW 表并写明理由，不允许静默放过。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(process.cwd(), 'src')
const MIN_FILES = 40
const SENTINEL = 'views/ProcessesView.vue'
/** 显式豁免：键 = 相对 src 路径，值 = 理由。当前为空。 */
const ALLOW = new Map()

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (name.endsWith('.vue')) out.push(p)
  }
  return out
}

const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '')

/** 扫一个文件内容，返回违规项数组 {kind, line}。 */
function scan(src) {
  const s = stripComments(src)
  const bad = []
  for (const m of s.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    const attrs = m[1]
    const inner = m[2]
    if (attrs.includes('aria-label') || !inner.includes('<Icon')) continue
    const text = inner.replace(/<Icon[^>]*\/?>/g, '').trim()
    if (!text) bad.push({ kind: 'aria-label', line: s.slice(0, m.index).split('\n').length })
  }
  for (const m of s.matchAll(/<p\b[^>]*class="err"[^>]*>/g)) {
    if (!m[0].includes('role="alert"')) {
      bad.push({ kind: 'role=alert', line: s.slice(0, m.index).split('\n').length })
    }
  }
  // 模态对话框：role="dialog" 的标签必须同时有 aria-modal="true"。
  // 用 [\s\S] 覆盖跨行标签（如 ExpandableTextarea 的属性分行书写）。
  for (const m of s.matchAll(/<[a-zA-Z][^>]*\brole="dialog"[^>]*>/g)) {
    if (!/aria-modal="true"/.test(m[0])) {
      bad.push({ kind: 'aria-modal', line: s.slice(0, m.index).split('\n').length })
    }
  }
  return bad
}

// 活性自检：判据必须能识别三种违规，否则正则失效会恒绿。
const probe = scan('<button title="x"><Icon name="gear" /></button>\n<p class="err">x</p>\n<div role="dialog" aria-label="x">x</div>')
for (const kind of ['aria-label', 'role=alert', 'aria-modal']) {
  if (!probe.some((b) => b.kind === kind)) {
    console.error(`  ✗ 活性自检失败：判据无法识别 ${kind} 违规，正则可能已失效`)
    process.exit(1)
  }
}

const files = walk(SRC)
if (files.length < MIN_FILES) {
  console.error(`  ✗ 只扫到 ${files.length} 个 .vue（期望 ≥${MIN_FILES}）：遍历失效？`)
  process.exit(1)
}
if (!files.some((f) => relative(SRC, f) === SENTINEL)) {
  console.error(`  ✗ 哨兵文件 ${SENTINEL} 未被扫描到：遍历失效`)
  process.exit(1)
}

let fail = 0
for (const f of files) {
  const rel = relative(SRC, f)
  if (ALLOW.has(rel)) continue
  for (const b of scan(readFileSync(f, 'utf8'))) {
    console.error(`  ✗ ${rel}:${b.line} 缺 ${b.kind}`)
    fail = 1
  }
}

if (fail) {
  console.error('FAIL：可访问性基线未达标——纯图标按钮须有 aria-label、错误条须有 role="alert"、对话框须有 aria-modal')
  process.exit(1)
}
console.log(`PASS：扫描 ${files.length} 个 .vue，aria-label / role=alert / aria-modal 基线均达标`)
