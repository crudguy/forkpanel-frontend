#!/usr/bin/env node
/**
 * 二次提权机制拆除守卫（前端侧）。
 *
 * 2026-12-07 全量拆除：顶栏「管理模式」、/auth/elevate、10013 事件与文案、
 * auth 会话的 elevated_until 全部移除。后端有全局 fail-closed 源码守卫
 * （routes.rs 的 elevation_mechanism_is_absent_from_all_production_code），
 * 但前端此前没有任何防线：重新加一个按钮、把错误码映射抄回来、或在注释里
 * 重新写「顶栏管理模式」都不会让 tsc / build / 单测变红——用户又会看到
 * 一个点了没反应的控件。
 *
 * ⚠ 恒绿纪律：先断言反例逐词可识别（禁词识别不到就是空守卫），再扫描源码。
 *   只禁机制标识符与错误码，不禁「防提权 / docker 提权到宿主 root」这类
 *   **通用安全语义**的中文表述——那些不是二次提权机制。
 */
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join, relative, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SRC = join(ROOT, 'src')
const errors = []
const must = (ok, msg) => { if (!ok) errors.push(msg) }

const BANNED = [
  'elevated_until',              // 会话里的提权到期字段
  'auth/elevate',                // 已删除的端点
  'panel:elevation-required',    // 已删除的全局事件
  '10013',                       // 需要提权 / 提权失败错误码
  '10014',
  'ManagementMode',              // 已删除的组件
  '管理模式',                    // 指向不存在控件的用户可见文案
]
const EXT = new Set(['.ts', '.vue', '.css', '.js', '.mjs'])

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (EXT.has(extname(p))) out.push(p)
  }
  return out
}

function hits(text) {
  return BANNED.filter((t) => text.includes(t))
}

function finish() {
  if (errors.length) {
    for (const e of errors) console.error(`  ✗ ${e}`)
    console.error(`FAIL：二次提权拆除守卫 ${errors.length} 项未通过`)
    process.exit(1)
  }
  console.log('== 二次提权拆除守卫 ==')
  console.log('  ✓ [1] 活性自检：扫描前提成立，7 个禁词反例逐词可识别')
  console.log('  ✓ [2] ManagementMode 组件与行为测试文件已删除')
  console.log('  ✓ [3] 前端源码无提权字段 / 端点 / 事件 / 错误码 / 文案残留')
  console.log('PASS：管理模式不会从前端回潮')
}

// ── 活性自检：扫错目录 / 禁词写错都必须判红，不许静默通过 ────────────────
for (const f of ['src/api/client.ts', 'src/stores/auth.ts', 'src/api/endpoints.ts']) {
  must(existsSync(join(ROOT, f)), `扫描前提失效：缺 ${f}`)
}
for (const t of BANNED) {
  must(hits(`probe ${t} probe`).includes(t), `反例自检失败：禁词 ${t} 识别不到（守卫恒绿）`)
}
must(!existsSync(join(SRC, 'components/ManagementMode.vue')), 'ManagementMode.vue 又回来了')
must(!existsSync(join(SRC, 'components/ManagementMode.behavior.test.ts')), 'ManagementMode 行为测试又回来了')

let files = []
try {
  files = walk(SRC)
} catch (e) {
  must(false, `源码遍历失败：${e.message}`)
}
must(files.length >= 300, `扫描前提失效：只找到 ${files.length} 个前端源码文件（应在 300 以上）`)
if (errors.length) finish()

// ── 扫描：逐文件报出命中词，不把「全仓 grep 到就算过」当判据 ──────────────
for (const p of files) {
  const found = hits(readFileSync(p, 'utf8'))
  if (found.length) must(false, `${relative(ROOT, p)}: ${found.join(' / ')}`)
}
finish()
