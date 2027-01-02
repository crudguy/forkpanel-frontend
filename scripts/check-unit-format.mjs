#!/usr/bin/env node
// F-21 接线守卫：单位标签与运行时长的**单一事实源**。
//
// 为什么：行为测试（src/api/types.test.ts）只能证明 fmtSize / fmtKib / fmtUptime
// 这三个共享函数本身输出正确，挡不住「某个视图又自己写了一份」——而 F-21 的
// 原始症状恰恰就是同一份 mem_used_kib 在体检报告标 8.0 GiB、在概览标 8.0 GB。
// 本项目已有教训：抽公共函数后不配防长回去的守卫，两个版本后会各写各的。
//
// 四条判据：① 共享函数只在 api/types.ts 定义，别处 0 处；② 视图确实从
// @/api/types 引入并调用；③ 视图代码里不再出现十进制容量标签字面量；
// ④ 绝对时间只能经 types.ts 的 fmt* / dt* 渲染（禁止手工从 Date 取时间字段）。
//    ④ 是同一类病的另一面：时区开关只对「走了共享函数」的地方生效，谁自己
//    `d.getHours()` 谁就不跟随——切 UTC 后站点列表单元格不动而 title 变、
//    曲线轴 12:40 与日志页 04:40 像两个时刻，页面看上去一切正常。
// ⚠ 扫描式断言先做活性自检（哨兵 + 扫描数量下限），否则集合为空时恒绿。
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SRC = join(ROOT, 'src')
const TYPES = 'src/api/types.ts'

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.ts') || e.name.endsWith('.vue')) out.push(relative(ROOT, p))
  }
  return out
}

/** 剔行注释、块注释与 HTML 注释；保留字符串/模板串原文（标签检查要在串里做）。 */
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

const files = walk(SRC)
const srcOf = new Map(files.map((f) => [f, readFileSync(join(ROOT, f), 'utf8')]))
const codeOf = new Map(files.map((f) => [f, stripComments(srcOf.get(f))]))
const errors = []

// ── 活性自检 ──
if (files.length < 60) {
  errors.push(`扫描只覆盖 ${files.length} 个文件（预期 ≥60），扫描器可能已失效`)
}
const types = codeOf.get(TYPES)
if (!types || !types.includes('export function fmtSize')) {
  errors.push(`哨兵失效：${TYPES} 里找不到 fmtSize，扫描器可能已失效`)
}

// ① 单一事实源
const OWNED = ['fmtSize', 'fmtKib', 'fmtUptime', 'fmtUp']
for (const name of OWNED) {
  const defs = [...codeOf.entries()]
    .filter(([f, c]) => new RegExp(`\\bfunction\\s+${name}\\s*\\(`).test(c))
    .map(([f]) => f)
  const inTypes = defs.filter((f) => f === TYPES).length
  const expected = name === 'fmtUp' ? 0 : 1
  if (inTypes !== expected) {
    errors.push(`${TYPES} 里 function ${name} 定义 ${inTypes} 处（应为 ${expected}）`)
  }
  const elsewhere = defs.filter((f) => f !== TYPES)
  if (elsewhere.length) errors.push(`${name} 在别处被重复定义：${elsewhere.join(', ')}`)
}

// ② 两页接线：必须 import 且真的调用
const WIRING = [
  ['src/views/AssistantView.vue', ['fmtKib', 'fmtUptime']],
  ['src/views/DashboardView.vue', ['fmtUptime']],
  // 便签时间已抽到 useServerNotes（Dashboard 大视图拆分样板），判据跟着实现走，
  // 否则视图里不再出现 fmtMonthDay 会让这条守卫误报——而它要防的「手写时间格式」仍在。
  ['src/composables/useServerNotes.ts', ['fmtMonthDay']],
  // 时区口径的接线（判据 ④ 的另一半：抽了函数还得真用上）
  ['src/views/AuditView.vue', ['tsToDtInput', 'dtInputToTs', 'dayStartTs']],
  ['src/views/SystemView.vue', ['fmtHms', 'fmtMonthDayTime']],
  ['src/composables/siteState.ts', ['fmtMonthDayTime']],
]
for (const [f, names] of WIRING) {
  const code = codeOf.get(f)
  if (!code) { errors.push(`哨兵失效：找不到 ${f}`); continue }
  const importLine = (srcOf.get(f).match(/import\s*\{[^}]*\}\s*from\s*'@\/api\/types'/g) ?? []).join(' ')
  for (const name of names) {
    if (!importLine.includes(name)) errors.push(`${f} 没有从 @/api/types 引入 ${name}`)
    if (!new RegExp(`\\b${name}\\s*\\(`).test(code)) errors.push(`${f} 里没有调用 ${name}（import 了却没用）`)
  }
}

// ③ 十进制容量标签不许回到视图代码里（1024 递进必须配 IEC 标签）
//    Mbps / Kbps 是网络速率（十进制正确），它们是连写单词，\b 不会命中。
const DECIMAL = /\b(?:GB|MB|TB|KB|PB)\b/
for (const [f, code] of codeOf) {
  if (!f.startsWith('src/views/') && !f.startsWith('src/components/')) continue
  if (f.endsWith('.test.ts')) continue
  for (const m of code.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)) {
    const body = m[1] ?? m[2] ?? m[3] ?? ''
    if (DECIMAL.test(body)) errors.push(`${f} 仍有十进制容量标签：${body.trim().slice(0, 48)}`)
  }
}

// ③ 的活性自检：证明标签扫描确实抓到了 IEC 标签，不是空集恒真。
// 概览的容量格式化已抽到 dashboardMetrics.ts（DashboardView 大视图拆分）：
// 判据跟着实现走，否则视图里不再出现 GiB 会让这条守卫误报——而它要防的
// 「手写十进制标签」仍在。阈值 4：内存已用/总量、磁盘单位、fmtMem 兜底。
const dash = codeOf.get('src/composables/dashboardMetrics.ts') ?? ''
if ((dash.match(/GiB/g) ?? []).length < 4) {
  errors.push('活性自检失败：dashboardMetrics.ts 里 GiB 少于 4 处，标签扫描可能已失效')
}

// ── ④ 时区口径：绝对时间一律经 types.ts，禁止手工从 Date 取字段 ──
const TIME_OWNED = [
  'fmtDateTime', 'fmtDate', 'fmtTime', 'fmtHms', 'fmtMonthDay', 'fmtMonthDayTime',
  'tsToDtInput', 'dtInputToTs', 'dayStartTs',
]
for (const name of TIME_OWNED) {
  const defs = [...codeOf.entries()]
    .filter(([f, c]) => new RegExp(`\\b(?:export\\s+)?function\\s+${name}\\s*\\(`).test(c))
    .map(([f]) => f)
  if (!defs.includes(TYPES)) errors.push(`${TYPES} 里找不到 ${name}：时间口径的单一事实源被改名或删除`)
  const elsewhere = defs.filter((f) => f !== TYPES)
  if (elsewhere.length) errors.push(`${name} 在别处被重复定义：${elsewhere.join(', ')}`)
}

// 手工从 Date 取时间字段 = 绕过 timeMode。types.ts 自己实现，测试文件可自算期望。
const DATE_FIELD = /\.get(?:UTC)?(?:FullYear|Month|Date|Hours|Minutes|Seconds)\(/
for (const [f, c] of codeOf) {
  if (f === TYPES || f.endsWith('.test.ts')) continue
  const m = c.match(DATE_FIELD)
  if (m) errors.push(`${f} 手工从 Date 取时间字段（改用 @/api/types 的 fmt* / dt*，否则切 UTC 不跟随）：${m[0]}`)
}

// toISOString / toLocale*String 恒按 UTC 或浏览器 locale，同样绕开显示时区与统一格式
const LOCALE_ISO = /\.(?:toISOString|toLocaleString|toLocaleDateString|toLocaleTimeString)\(/
for (const [f, c] of codeOf) {
  if (f === TYPES || f.endsWith('.test.ts')) continue
  const m = c.match(LOCALE_ISO)
  if (m) errors.push(`${f} 直接用 ${m[0]}（恒 UTC 或随 locale 漂移，改用 @/api/types 的 fmt*）：${m[0]}`)
}

// 活性自检：正则必须在 types.ts 上真命中，否则上面两个循环等于空转
const typesCode = codeOf.get(TYPES) ?? ''
if (!DATE_FIELD.test(typesCode)) errors.push('活性自检失败：types.ts 里匹配不到 Date 取值，时间字段扫描可能已失效')
if (!typesCode.includes('getUTCHours()')) errors.push('活性自检失败：types.ts 里找不到 getUTCHours()，UTC 分支可能已不存在')

// ④-b <html data-time> 必须「写入 + 消费」成对。只写不读＝假挂点（它曾长期无人读），
//      只读不写＝徽标永远不出现；而模板里若再写 v-if="timeMode"，又变成两个事实源。
const layout = codeOf.get('src/layouts/MainLayout.vue') ?? ''
if (!layout) errors.push('哨兵失效：找不到 src/layouts/MainLayout.vue')
// 必须钉在 setTimeMode 体内：模块顶部还有一处初始化写入，只断言「全文出现过
// dataset.time」会让「切换时不再写」静默通过（徽标从此不跟随）。
if (!/function\s+setTimeMode\s*\([\s\S]{0,400}?dataset\.time\s*=/.test(typesCode)) {
  errors.push(`${TYPES} 的 setTimeMode 不再写 <html data-time>：顶栏 UTC 徽标将不再跟随切换`)
}
if (!/\.tz-chip\s*\{[^}]*display:\s*none/.test(layout)) {
  errors.push('MainLayout 的 .tz-chip 默认不是 display:none：本地模式下会占位、且 AT 仍能读到')
}
if (!/html\[data-time='utc'\]\s*\.tz-chip\s*\{\s*display:\s*inline-flex/.test(layout)) {
  errors.push('MainLayout 没有用 html[data-time=utc] 显示 .tz-chip：data-time 又成了无消费者的挂点')
}
// 360px 实测：带徽标时 .title-block 被压到 0（页面标题整块消失），必须在 <=480 收起
if (!/@media \(max-width: 480px\)[\s\S]*?html\[data-time='utc'\]\s*\.tz-chip\s*\{\s*display:\s*none/.test(layout)) {
  errors.push('<=480 未收起 .tz-chip：窄屏下标题块会被压到 0')
}
if (/<button[^>]*(?:tz-chip[^>]*v-if="timeMode|v-if="timeMode[^>]*tz-chip)/.test(layout)) {
  errors.push('.tz-chip 用 v-if 判 timeMode：与 data-time 形成两个事实源')
}

if (errors.length) {
  console.error(`✗ F-21 单位接线守卫失败（${errors.length} 条）：`)
  for (const e of errors) console.error(`    ${e}`)
  process.exit(1)
}
console.log(`✓ F-21：${files.length} 个文件，单位/时间共享函数单一事实源 + 接线 + 无十进制容量标签 + 时间一律经 timeMode`)
