#!/usr/bin/env node
// 防火墙「端口规则」表单行布局守卫。
// 白名单模型后表单只剩 端口 / 来源 / 备注 三列：只有「放行」动作，禁用走删除放行记录。
// 守卫钉住三列相对权重（端口/备注最宽、来源居中），并断言动作下拉已从模板与样式中移除，
// 防止有人把 deny/reject 选择器改回来。判据指向被检查的 FirewallView.vue，
// 并用好/坏样本自检解析链路，避免「没找到 = 通过」的恒绿守卫。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const FILE = join(ROOT, 'src/views/FirewallView.vue')

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '')
}
function styleText(s) {
  return [...s.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n')
}
function declarations(body) {
  const out = {}
  for (const part of body.split(';')) {
    const m = /^\s*([a-z-]+)\s*:\s*([^;]+?)\s*$/.exec(part)
    if (m) out[m[1]] = m[2].trim()
  }
  return out
}
function colRules(rawCss) {
  const out = {}
  for (const m of stripComments(rawCss).matchAll(
    /\.row\s*>\s*label\.(fw-form-[a-z]+)\s*\{([^{}]*)\}/g)) {
    out[m[1]] = declarations(m[2]).flex
  }
  return out
}

const COLS = {
  'fw-form-port': '1.35 1 0%',
  'fw-form-src': '1 1 0%',
  'fw-form-cmt': '1.35 1 0%',
}
const COL_KEYS = Object.keys(COLS)
const weight = (flex) => Number.parseFloat(flex ?? '')

let failed = false
function check(ok, label) {
  if (ok) console.log(`  ✓ ${label}`)
  else { console.error(`  ✗ ${label}`); failed = true }
}

console.log('== 防火墙表单行三列宽度守卫（白名单模型） ==')

const GOOD_COLS = COL_KEYS.map((k) => `.row > label.${k} { flex: ${COLS[k]}; }`).join('\n')
const BAD_COLS = GOOD_COLS.replace('flex: 1.35 1 0%', 'flex: 0 0 168px')
check(Object.keys(colRules(GOOD_COLS)).length === 3, '[1] 三列好样本能被解析检出（活性自检）')
check(colRules(BAD_COLS)['fw-form-port'] === '0 0 168px', '[2] 写死 px 的坏样本能被识别')
check(Object.keys(colRules('/* .row > label.fw-form-port { flex: 1.35 1 0%; } */')).length === 0,
  '[3] 注释里的列宽不参与判定')

const src = readFileSync(FILE, 'utf8')
const css = styleText(src)
const cols = colRules(css)
const keys = Object.keys(cols)
check(keys.length === COL_KEYS.length && COL_KEYS.every((k) => k in cols),
  `[4] 三列定义齐全（实际 ${keys.join(',') || '无'}）`)
for (const k of COL_KEYS) {
  check(cols[k] === COLS[k], `[5-${k}] ${k} flex=${COLS[k]}（实际 ${cols[k] ?? '无'}）`)
  const uses = [...src.matchAll(new RegExp(`class="${k}"`, 'g'))].length
  check(uses === 1, `[6-${k}] 模板中恰好使用 1 次（实际 ${uses}）`)
}
check(weight(cols['fw-form-port']) === weight(cols['fw-form-cmt'])
  && weight(cols['fw-form-port']) > weight(cols['fw-form-src']),
  '[7] 端口与备注同权且比来源宽')
check(!('fw-form-act' in cols), '[8] 动作列必须移除（白名单模型只有放行）')
check(!/select\.fw-action/.test(css) && !/class="fw-action"/.test(src),
  '[9] 动作下拉必须从样式与模板中移除')
check(!/value="deny"|value="reject"/.test(src),
  '[10] 表单不得再出现 deny/reject 选项')

if (failed) process.exit(1)
console.log('PASS：防火墙表单行布局契约通过')
