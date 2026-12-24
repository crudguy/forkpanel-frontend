#!/usr/bin/env node
// 页签吸顶布局守卫（2026-12-18 两项 UI 反馈修复 + 设置页吸顶）。
//
// 为什么需要：两个 bug 都是「构建/类型/DOM 断言全绿，只有真机几何看得见」——
//   ① 软件与服务页的软件页签整页滚动，Tab 没吸顶，滚到中部看不到在哪一签；
//   ② 定高列表页（进程/防火墙/审计/计划/任务）里 sticky Tab 的 top:58px 被
//      当偏移加到静态位置，在顶栏下留 58px 空白块，审计页 Tab 按钮还压到筛选卡上。
//   ③ 设置页整页滚动，但页签条包在 .tabs-row(overflow-x:auto) 里——overflow 祖先
//      会截断内部 .tabs 的 sticky，Tab 跟着内容滚走，切签必须先滚回顶部。
// 真机已量过（改前 tab.top 80→138，改后回 80；软件页 tab 滚 300px 仍固定 85），
// 这里用源码守卫钉住三条契约，防止后续改动让它们悄悄回潮。
//
// 判据指向被检查的文件（main.css / ServicesView.vue / SettingsView.vue），并做坏样本自检：
// 正则写错导致「没找到 = 通过」时守卫须真转红（见脚本末尾 selfTest）。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MAIN_CSS = readFileSync(join(ROOT, 'src/styles/main.css'), 'utf8')
const SERVICES = readFileSync(join(ROOT, 'src/views/ServicesView.vue'), 'utf8')
const SETTINGS = readFileSync(join(ROOT, 'src/views/SettingsView.vue'), 'utf8')

function fail(msg) { console.error('✗ ' + msg); process.exit(1) }

/** 抽指定选择器的全部声明块（转义选择器里的正则元字符）。 */
function decls(css, selector) {
  const re = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'g')
  const out = []
  let x
  while ((x = re.exec(css))) out.push(x[1])
  return out
}

// ── 判据 1：定高列表页取消 Tab 吸顶（issue 2）──────────────────────────
// 必须是 .shell:has(.list-fill) 作用域 + .tabs.tabs-sticky + position:static，
// 三者缺一：少了 :has 作用域会误伤滚动页的吸顶，少了 .tabs-sticky 不命中。
const off = decls(MAIN_CSS, '.shell:has(.list-fill) .tabs.tabs-sticky')
if (off.length !== 1) fail(`定高页取消 Tab 吸顶规则应有且仅有 1 处，实测 ${off.length} 处`)
if (!/position:\s*static/.test(off[0])) fail('定高页 Tab 未设 position:static（空白块/按钮错位会回潮）')

// ── 判据 2：软件页签工具行吸顶（issue 1）───────────────────────────────
// 模板侧：head-sticky 必须绑在 tab === 'software' 上（服务定高页不吸顶）。
if (!/:class="\{ 'head-sticky': tab === 'software' \}"/.test(SERVICES)) {
  fail('软件页签工具行未绑定 head-sticky（tab === \'software\'）——吸顶开关没落到模板')
}
// 样式侧：position:sticky + top:topbar + 负 margin 抵消 content padding + 等量 padding。
const styleBlock = SERVICES.match(/<style[\s\S]*<\/style>/)
if (!styleBlock) fail('ServicesView.vue 找不到 <style> 区段')
const sticky = decls(styleBlock[0], '.head-sticky')
if (sticky.length !== 1) fail(`.head-sticky 声明块应有且仅有 1 处，实测 ${sticky.length} 处`)
const body = sticky[0]
if (!/position:\s*sticky/.test(body)) fail('.head-sticky 未设 position:sticky（Tab 不会吸顶）')
if (!/top:\s*var\(--topbar-h\)/.test(body)) fail('.head-sticky 的 top 未取 --topbar-h（吸顶阈值与顶栏不一致）')
if (!/margin-top:\s*calc\(-1 \* var\(--content-pt\)\)/.test(body)) {
  fail('.head-sticky 未用负 margin-top 抵消 content padding（吸顶瞬间会有 22px 偏移感）')
}
if (!/padding:\s*var\(--content-pt\)/.test(body)) {
  fail('.head-sticky 未补等量 padding-top（控件视觉位置会随滚动改变）')
}

// ── 判据 3：设置页页签条吸顶（issue 3）─────────────────────────────────
// 模板侧：必须挂上 row 级吸顶类——吸顶只能落在 .tabs-row 上（它是 overflow-x 横滚容器，
// 内部 .tabs 的 sticky 会被截断），只写 tabs-row 等于没吸顶。
if (!/class="tabs-row tabs-row-sticky"/.test(SETTINGS)) {
  fail('设置页页签条未挂 tabs-row-sticky——整页滚动时 Tab 会跟着内容滚走')
}
// 样式侧：sticky + top 取顶栏高 + 不透明底色（半透明会让滚过的卡片透出来）。
const rowSticky = decls(MAIN_CSS, '.tabs-row.tabs-row-sticky')
if (rowSticky.length !== 1) fail(`.tabs-row.tabs-row-sticky 声明块应有且仅有 1 处，实测 ${rowSticky.length} 处`)
if (!/position:\s*sticky/.test(rowSticky[0])) fail('设置页页签条未设 position:sticky（吸顶失效）')
if (!/top:\s*var\(--topbar-h\)/.test(rowSticky[0])) fail('设置页页签条 top 未取 --topbar-h（吸顶阈值与顶栏不一致）')
if (!/background:\s*var\(--c-bg\)/.test(rowSticky[0])) fail('设置页页签条底色不透明（滚过的卡片会透出来）')

// ── 活性自检：坏样本必须让每条判据真转红 ───────────────────────────────
function selfTest() {
  const badOff = MAIN_CSS.replace('position: static; }', 'position: sticky; }')
  if (decls(badOff, '.shell:has(.list-fill) .tabs.tabs-sticky').some(b => /position:\s*static/.test(b))) {
    throw new Error('自检失败：定高页 static→sticky 没被检出')
  }
  const badTpl = SERVICES.replace("tab === 'software'", "tab === 'services'")
  if (/tab === 'software'/.test(badTpl.split('<style')[0])) {
    throw new Error('自检失败：模板 software→services 没被检出')
  }
  const badCss = SERVICES.replace('position: sticky; top: var(--topbar-h); z-index: 20;', 'position: static; top: 0; z-index: 20;')
  const badBlock = badCss.match(/<style[\s\S]*<\/style>/)
  if (decls(badBlock[0], '.head-sticky').some(b => /position:\s*sticky/.test(b) && /top:\s*var\(--topbar-h\)/.test(b))) {
    throw new Error('自检失败：sticky→static 没被检出')
  }
  const badSettings = SETTINGS.replace('class="tabs-row tabs-row-sticky"', 'class="tabs-row"')
  if (/class="tabs-row tabs-row-sticky"/.test(badSettings)) {
    throw new Error('自检失败：设置页 tabs-row-sticky 缺失没被检出')
  }
  const badRowCss = MAIN_CSS.replace(/\.tabs-row\.tabs-row-sticky \{[^}]*\}/, '.tabs-row.tabs-row-sticky {\n  margin-bottom: 0;\n}')
  if (/position:\s*sticky/.test(decls(badRowCss, '.tabs-row.tabs-row-sticky')[0] ?? '')) {
    throw new Error('自检失败：设置页 row 吸顶被摘掉没被检出')
  }
}
selfTest()

console.log('✓ 定高列表页 Tab 取消吸顶（.shell:has(.list-fill) .tabs.tabs-sticky → static）')
console.log("✓ 软件页签工具行吸顶（head-sticky on tab==='software'，阈值/偏移补偿齐全）")
console.log('✓ 设置页页签条吸顶（.tabs-row-sticky：sticky + top:--topbar-h + 不透明底色）')
console.log('check-tab-sticky-layout: PASS')
