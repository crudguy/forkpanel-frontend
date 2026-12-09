#!/usr/bin/env node
/**
 * 构建产物「只保留代码」守卫：dist 下 js/css 无法务注释、html/svg 无带内容的注释。
 *
 * js/css：esbuild 会剥掉普通注释，唯一可能残留的是「法务注释」（`/*!` 开头、
 * `@license`、`@preserve`、版权头）与 `sourceMappingURL`。判定只查这些标记，
 * **不**用裸 `/*` —— 压缩后的 Vue 代码里有 `startsWith("/*")` 字符串，裸查会误杀。
 *
 * html/svg：源码 index.html 顶部有开发说明注释，Vite 默认原样拷进 dist，
 * 会被 rust-embed 内嵌并直接发给浏览器（2026-12-08 实机发现）。
 * vite.config.ts 的 strip-html-comments 构建期剥掉，这里复核。
 *
 * ⚠ **`<!---->`（空注释标签）是可接受的 Vue 锚点，不算缺陷**：
 * 它是 Vue 3 运行时在 `v-if`/`v-show`/`v-for` 处插入的 DOM 占位符，
 * 作为字面量字符串打进 `vendor.*.js`（Vue runtime-core 的 createComment 实现），
 * 是 JS 代码的一部分、不是 HTML 注释。浏览器 F12 看到的 `<!---->` 是 JS 执行
 * 后插进 DOM 的，不在发行产物里——构建期剥不掉，除非把所有 `v-if` 改条件渲染。
 * 所以本守卫只拦「带内容的注释」`<!-- ... -->`（含 `<!--` 后紧跟非空字符），
 * **不**拦 `<!---->`。若将来有人把开发说明写进 HTML 注释、但内容恰好是空或只有
 * 空白，这里会漏掉——可接受（空注释无信息）。
 *
 * 用法：node scripts/check-no-comments.mjs [dist 目录]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = process.argv[2] ?? 'dist'

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

const all = walk(ROOT)
const code = all.filter((f) => /\.(js|css)$/.test(f))
const markup = all.filter((f) => /\.(html|htm|svg)$/.test(f))
const rel = (f) => relative(ROOT, f)

if (!code.length || !markup.length || !markup.some((f) => f.endsWith('index.html'))) {
  console.error(`check-no-comments: ${ROOT} 下没有 js/css 或 index.html（先跑 vite build）`)
  process.exit(1)
}

const CODE_MARKERS = [
  ['/*! 法务块注释', /\/\*!/],
  ['@license 版权头', /\/\*[\s\S]{0,300}?@license/i],
  ['@preserve 版权头', /\/\*[\s\S]{0,300}?@preserve/i],
  ['Copyright 版权头', /\/\*[\s\S]{0,300}?copyright/i],
  ['//! 法务行注释', /\/\/!/],
  ['sourceMappingURL 指令', /\/\/#\s*sourceMappingURL/],
]

let bad = 0
for (const f of code) {
  const text = readFileSync(f, 'utf8')
  for (const [name, re] of CODE_MARKERS) {
    if (re.test(text)) {
      bad++
      console.error(`  ✗ ${rel(f)}: 命中「${name}」`)
    }
  }
}
for (const f of markup) {
  const text = readFileSync(f, 'utf8')
  // 只拦带内容的注释：`<!--` 后紧跟非空白非 `->` 的字符。
  // `<!---->`（空注释，Vue 锚点）与 `<!--  -->`（纯空白注释）都放行。
  // 匹配：<!-- 后第一个字符既不是 '-'（空注释开头）也不是空白/行尾（纯空白注释）。
  const hits = text.match(/<!--(?!\s*$)(?![\s]*-->)(?![\s]*-)/g) ?? []
  // 上面正则在「带内容注释」`<!-- foo -->` 上能命中；在 `<!---->` / `<!-- -->` /
  // `<!--   -->` 上三个负向前瞻各挡一道，都不命中。
  if (hits.length) {
    bad += hits.length
    const empty = (text.match(/<!---->/g) ?? []).length
    console.error(`  ✗ ${rel(f)}: ${hits.length} 处带内容注释（另有 ${empty} 处空注释标签，属 Vue 锚点不算缺陷）`)
  }
}
if (bad) {
  console.error(`check-no-comments: ${bad} 处注释残留——构建规则：产物只保留代码`)
  process.exit(1)
}
console.log(`check-no-comments: PASS（${code.length} 个 js/css + ${markup.length} 个 html/svg 无注释）`)
