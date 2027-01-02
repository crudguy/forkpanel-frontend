#!/usr/bin/env node
/**
 * 通用工具类守卫：`.ellipsis` / `.ellipsis-col` / `.muted`（复盘 S-05、S-06）。
 *
 * 为什么需要：这三个类的问题全是「样式层」的，`vue-tsc` / `vite build` / 单测
 * 一律看不见——jsdom 不求值样式与媒体查询。此前的退化是具体的：
 *   - `.ellipsis` 把表格专用的 `max-width:0` 绑进通用类 ⇒ flex 行里元素被压成
 *     0 宽，逼出 3 处绕过（WAF 套用弹窗写 `max-width:none`、站点配置路径自抄
 *     三件套、窄屏再整段解除），另有 2 个组件逐字复制同一规则；
 *   - `.muted` 在安全页被就地改成另一种灰，同一类名在不同页深浅不一。
 *
 * 判据：
 *   [1] main.css 的 `.ellipsis` 规则不含 max-width；`.ellipsis-col` 才有 max-width:0
 *       且继承省略三件套；
 *   [2] 窄屏降级仍针对 `td.ellipsis-col`（改成 td.ellipsis 会让弹性列在 <=720px
 *       被压成 0 宽，真机才看得见）；
 *   [3] 模板里 `<td>` 必须用 `.ellipsis-col`，非 td 元素不得用 `.ellipsis-col`；
 *   [4] `.vue` 的 style 块不得重定义 `.ellipsis` / `.ellipsis-col` / `.muted`，
 *       也不得给 `.ellipsis` 选择器补 max-width（绕过写法的两种形态）；
 *   [5] 活性自检：`.muted` 在 main.css 只定义一次、扫描到的 td.ellipsis-col
 *       数量与文件数合理——扫错目录 / 正则失效时直接判红，不静默通过。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, 'src')
const errors = []

const stripCssComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ')
const stripHtmlComments = (s) => s.replace(/<!--[\s\S]*?-->/g, ' ')

/** 所有「选择器列表里恰好含 token」的规则体（token 按项精确匹配，避免 .ellipsis 吃掉 .ellipsis-col） */
function ruleBodies(css, token) {
  const out = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(css))) {
    const sels = m[1].split(',').map((s) => s.trim())
    if (sels.includes(token)) out.push(m[2])
  }
  return out
}

// ── [1] main.css 的职责划分 ──
const css = stripCssComments(readFileSync(join(SRC, 'styles/main.css'), 'utf8'))
const ellBodies = ruleBodies(css, '.ellipsis')
if (ellBodies.length === 0) {
  errors.push('[哨兵] main.css 里找不到 .ellipsis 规则（扫描器失效或类被删）')
} else if (ellBodies.some((b) => /max-width\s*:/.test(b))) {
  errors.push('.ellipsis 规则带回了 max-width：通用类里的 max-width:0 会把 flex 行元素压成 0 宽')
}
const colBodies = ruleBodies(css, '.ellipsis-col')
if (colBodies.length === 0) {
  errors.push('[哨兵] main.css 里找不到 .ellipsis-col 规则（表格列截断失去单一来源）')
} else {
  const joined = colBodies.join(';')
  if (!/max-width\s*:\s*0/.test(joined)) errors.push('.ellipsis-col 缺 max-width:0（fixed 布局下不再按列宽截断）')
  if (!/text-overflow\s*:\s*ellipsis/.test(joined)) errors.push('.ellipsis-col 没有继承省略三件套')
}
const mutedDefs = (css.match(/(?:^|\n)\s*\.muted\s*\{/g) ?? []).length
if (mutedDefs !== 1) {
  errors.push(`main.css 里 .muted 定义 ${mutedDefs} 处（应恰好 1 处）：全局工具类只能有一个色值`)
}

// ── [2] 窄屏解除 must target td.ellipsis-col ──
if (!/\.card\.flush table\.fixed td\.ellipsis-col\s*\{/.test(css)) {
  errors.push('窄屏（<=720px）表格降级没有解除 td.ellipsis-col 的 max-width:0：弹性列会被压成 0 宽')
}
if (/td\.ellipsis\s*\{/.test(css)) {
  errors.push('main.css 仍在用 td.ellipsis 选择器：表格列必须写 .ellipsis-col')
}

// ── 扫描 .vue ──
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (name.endsWith('.vue')) out.push(p)
  }
  return out
}

const files = walk(SRC)
const TAG_RE = /<([a-zA-Z][\w-]*)\b([^>]*)>/g
const CLASS_RE = /\bclass="([^"]*)"/g
let tdCol = 0
let tdTotal = 0

for (const abs of files) {
  const rel = relative(SRC, abs).split('\\').join('/')
  const raw = readFileSync(abs, 'utf8')
  // 只扫模板块：<script> 里的比较运算符（`a < b`）会被朴素的标签正则误认成标签
  const tpl = raw.match(/<template[\s>][\s\S]*<\/template>/)
  const html = tpl ? stripHtmlComments(tpl[0]) : ''

  // ── [3] 模板：td 用 ellipsis-col；非 td 不得用 ellipsis-col ──
  TAG_RE.lastIndex = 0
  let t
  while ((t = TAG_RE.exec(html))) {
    const tag = t[1].toLowerCase()
    const attrs = t[2]
    CLASS_RE.lastIndex = 0
    let c
    while ((c = CLASS_RE.exec(attrs))) {
      const tokens = c[1].split(/\s+/).filter(Boolean)
      if (tag === 'td') {
        tdTotal += 1
        if (tokens.includes('ellipsis-col')) tdCol += 1
        if (tokens.includes('ellipsis')) {
          errors.push(`[${rel}] <td class="...ellipsis..."> 必须写 .ellipsis-col（表格列专用，通用类不再带 max-width:0）`)
        }
      } else if (tokens.includes('ellipsis-col')) {
        errors.push(`[${rel}] <${tag}> 用了 .ellipsis-col：max-width:0 会把非表格元素压成 0 宽，改用 .ellipsis`)
      }
    }
  }

  // ── [4] style 块：不得重定义公共类 / 不得补 max-width ──
  const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/g
  let s
  while ((s = styleRe.exec(raw))) {
    const block = stripCssComments(s[1])
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g
    let r
    while ((r = ruleRe.exec(block))) {
      const sels = r[1].split(',').map((x) => x.trim()).filter(Boolean)
      const body = r[2]
      for (const sel of sels) {
        if (sel === '.ellipsis' || sel === '.ellipsis-col') {
          errors.push(`[${rel}] 私自重定义 ${sel}：截断方式只能来自 main.css`)
        }
        if (sel === '.muted') {
          errors.push(`[${rel}] 私自重定义 .muted：同名不同色会让人误以为是状态差异`)
        }
        if (/\.ellipsis(?![\w-])/.test(sel) && /max-width\s*:/.test(body)) {
          errors.push(`[${rel}] ${sel} 给 .ellipsis 补了 max-width：这是绕过通用类的旧写法`)
        }
      }
    }
  }
}

// ── [5] 活性自检 ──
if (tdTotal < 150) errors.push(`[哨兵] 只扫到 ${tdTotal} 个带 class 的 <td>（预期 ≥150），扫描可能失效`)
if (tdCol < 45) errors.push(`[哨兵] 只扫到 ${tdCol} 个 td.ellipsis-col（预期 ≥45），改名可能漏做`)
if (files.length < 100) errors.push(`[哨兵] 只扫到 ${files.length} 个 .vue（预期 ≥100），目录可能不对`)

if (errors.length) {
  for (const e of errors) console.error(`  ✗ ${e}`)
  console.error('check-utility-classes: FAIL')
  process.exit(1)
}
console.log(`check-utility-classes: PASS（.ellipsis 无 max-width、.ellipsis-col 只落在 td，`
  + `${tdCol} 个表格列已改；.muted 全局唯一定义）`)
