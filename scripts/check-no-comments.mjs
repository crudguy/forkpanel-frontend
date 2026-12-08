#!/usr/bin/env node
/**
 * 构建产物「只保留代码」守卫：dist 下 js/css 无法务注释、html/svg 无任何注释
 * （包括 `<!---->` 这种空注释标签）。
 *
 * js/css：esbuild 会剥掉普通注释，唯一可能残留的是「法务注释」（`/*!` 开头、
 * `@license`、`@preserve`、版权头）与 `sourceMappingURL`。判定只查这些标记，
 * **不**用裸 `/*` —— 压缩后的 Vue 代码里有 `startsWith("/*")` 字符串，裸查会误杀。
 *
 * html/svg：源码 index.html 顶部有开发说明注释，Vite 默认原样拷进 dist，
 * 会被 rust-embed 内嵌并直接发给浏览器（2026-12-08 实机发现）。
 * vite.config.ts 的 strip-html-comments 构建期剥掉，这里复核。
 * `<!--` 能同时命中整段注释与空注释标签，不许用「只查非空注释」放宽。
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
  const count = (text.match(/<!--/g) ?? []).length
  if (count) {
    bad += count
    const empty = (text.match(/<!---->/g) ?? []).length
    console.error(`  ✗ ${rel(f)}: ${count} 处 HTML 注释（其中空注释标签 ${empty} 处）`)
  }
}
if (bad) {
  console.error(`check-no-comments: ${bad} 处注释残留——构建规则：产物只保留代码`)
  process.exit(1)
}
console.log(`check-no-comments: PASS（${code.length} 个 js/css + ${markup.length} 个 html/svg 无注释）`)
