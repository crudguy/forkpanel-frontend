#!/usr/bin/env node
/**
 * toast 离场几何守卫：钉住「host 定宽 + 每条 fit-content 居中」这组规则。
 *
 * 为什么需要：.toast-leave-active 给离场元素设 position:absolute;left:0;right:0，
 * 其余 toast 才能走 .toast-move 平滑补位。但 host 若是 width:max-content（靠流内
 * 子元素撑宽），离场元素一脱离流，host 立刻塌成 0；left/right 又把离场条宽度绑到
 * 这个 0 宽容器上 ⇒ 只剩 padding/border 的 32px 竖条、文字逐字换行成 20 行、
 * 居中位置也漂到 left:50%。这种退化 tsc / build / DOM 存在性断言 / 单测全都看不见。
 *
 * ⚠ 本守卫只防规则被改回去，**不替代真机几何验证**：真正的判据是 CDP 探针量的
 *   「稳态与离场态宽/高/行数/位置逐字段相等」（见提交信息里的改前/改后数字）。
 *   判据必须落在被检查的具体规则块里，不许退化成「全文件 grep 到就算过」。
 *
 * ⚠ 恒绿纪律：先活性自检（哨兵齐全 + 三个规则块都提取到），再逐块断言；
 *   先剔 CSS 注释，防止注释里复述规则把判据喂饱。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const css = readFileSync(join(ROOT, 'src/styles/main.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
const errors = []
const must = (ok, msg) => { if (!ok) errors.push(msg) }

/** 精确取单个规则块：`.toast{` 不会误吃 `.toast-host` / `.toast .ic` / `.toast-code`。 */
function block(sel) {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(esc + '\\s*\\{([^}]*)\\}').exec(css)
  return m ? m[1] : null
}

function finish() {
  if (errors.length) {
    for (const e of errors) console.error(`  ✗ ${e}`)
    console.error(`FAIL：toast 离场几何守卫 ${errors.length} 项未通过`)
    process.exit(1)
  }
  console.log('== toast 离场几何守卫 ==')
  console.log('  ✓ [1] host 定宽，不含 width:max-content（离场不会塌成 0）')
  console.log('  ✓ [2] 每条 toast fit-content + margin-inline:auto，absolute 后仍按内容宽居中')
  console.log('  ✓ [3] leave-active 仍脱离流，其余项可走 .toast-move 平滑补位')
  console.log('PASS：离场元素宽度不受 host 塌缩影响')
}

// ── 活性自检：扫描前提不成立就直接判红，不许静默通过 ──────────────────────
for (const s of ['.toast-enter-from', '.toast-leave-to', '.toast-move', '.toast-code', '.toast-ok']) {
  must(css.includes(s), `扫描前提失效：main.css 里找不到 ${s}`)
}
const host = block('.toast-host')
const toast = block('.toast')
const leave = block('.toast-leave-active')
must(host !== null, '提取不到 .toast-host 规则块')
must(toast !== null, '提取不到 .toast 基类规则块')
must(leave !== null, '提取不到 .toast-leave-active 规则块')
if (!host || !toast || !leave) finish()

// ── ① host 宽度必须稳定，不能由流内子元素撑 ───────────────────────────────
must(!host.includes('max-content'), '.toast-host 又用回 width:max-content（离场会塌成 0 宽）')
must(host.includes('width: min(560px, 92vw)'), '.toast-host 缺稳定宽度 min(560px, 92vw)')
must(host.includes('position: fixed'), '.toast-host 必须 fixed（脱离文档流）')

// ── ② 每条 toast 自己按内容宽居中，absolute 后仍成立 ──────────────────────
must(toast.includes('width: fit-content'), '.toast 缺 width:fit-content（离场会被拉成 host 全宽 / 0 宽）')
must(toast.includes('max-width: 100%'), '.toast 缺 max-width:100%（窄屏会溢出）')
must(toast.includes('margin-inline: auto'), '.toast 缺 margin-inline:auto（left/right:0 时不会居中）')

// ── ③ 离场仍脱离流，保留平滑补位意图 ─────────────────────────────────────
must(leave.includes('position: absolute'), '.toast-leave-active 必须脱离流，否则 .toast-move 补位会跳')
must(leave.includes('left: 0; right: 0'), '.toast-leave-active 缺 left:0;right:0（与 margin:auto 配合居中）')

finish()
