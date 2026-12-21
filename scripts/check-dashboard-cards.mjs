#!/usr/bin/env node
/**
 * 概览页卡片 id 白名单跨端一致性守卫。
 *
 * 为什么需要：后端 `dashboard.rs` 用 `CARD_IDS` 校验布局 PATCH（id 在白名单内才接受），
 * 前端 `dashboardMetrics.ts` 的 `overviewCards()` 生成同一批卡片 id，`DashboardView.vue`
 * 的 `CARD_LABEL` 再维护一份展示名。任一端新增/改名卡片而另一端没跟上，tsc / build /
 * 单测全绿——症状是保存布局 400（用户完全看不懂）或新卡片永远无法加入布局。
 * 后端只有自己单测自检，缺跨端比对。
 *
 * 判据（先活性自检，再相等断言）：
 *   ① 后端 CARD_IDS 数组可解析且长度与声明一致；
 *   ② 前端 overviewCards 的 id 序列与后端逐一相等（顺序即默认顺序）；
 *   ③ CARD_LABEL 的 key 集合与后端集合相等；
 *   ④ 两侧解析结果非空（扫描前提不成立即判红，不静默 PASS）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backendRootOrExit } from './backend-root.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BE = backendRootOrExit('概览卡片 id 跨端守卫')
const fe = (rel) => readFileSync(join(ROOT, rel), 'utf8')

function beOrExit(rel) {
  const p = join(BE, rel)
  if (!existsSync(p)) {
    console.error(`  ✗ 后端仓缺 ${rel}：检出的后端仓版本落后或 PANEL_BACKEND_ROOT 指错（${BE}）`)
    console.error('    请先推送后端仓对应提交，再推送前端仓；已推送则复核 PANEL_BACKEND_ROOT。')
    console.error('FAIL：概览卡片 id 跨端守卫扫描前提不成立（跨仓版本不同步）')
    process.exit(1)
  }
  return readFileSync(p, 'utf8')
}

function stripComments(s) {
  const out = []
  let i = 0
  let state = null
  while (i < s.length) {
    const c = s[i]
    if (state === null) {
      if (s.startsWith('//', i)) { state = 'line'; i += 2; out.push(' '); continue }
      if (s.startsWith('/*', i)) { state = 'block'; i += 2; out.push(' '); continue }
      if (c === "'" || c === '"' || c === '`') { state = c; out.push(c); i += 1; continue }
      out.push(c); i += 1
    } else if (state === 'line') {
      if (c === '\n') { state = null; out.push(c) } else out.push(' ')
      i += 1
    } else if (state === 'block') {
      if (s.startsWith('*/', i)) { state = null; i += 2; continue }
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

const errors = []
const must = (ok, msg) => { if (!ok) errors.push(msg) }

const beSrc = beOrExit('crates/panel-api/src/routes/dashboard.rs')
const beProd = stripComments(beSrc).split('#[cfg(test)]')[0]
const m = beProd.match(/const CARD_IDS:\s*\[&str;\s*(\d+)\]\s*=\s*\[([^\]]*)\]/)
must(!!m, '后端 dashboard.rs 里找不到 CARD_IDS 定义（判据指向的实现被改写/搬走）')
const beIds = m ? [...m[2].matchAll(/"([a-z0-9_]+)"/g)].map((x) => x[1]) : []
if (m) {
  must(Number(m[1]) === beIds.length, `CARD_IDS 声明长度 ${m[1]} 与实际元素数 ${beIds.length} 不一致`)
}
must(beIds.length > 0, '后端 CARD_IDS 解析为空（活性自检失败）')

const metricsSrc = stripComments(fe('src/composables/dashboardMetrics.ts'))
const fnAt = metricsSrc.indexOf('export function overviewCards(')
must(fnAt >= 0, 'dashboardMetrics.ts 找不到 overviewCards 函数')
let feIds = []
if (fnAt >= 0) {
  const tail = metricsSrc.slice(fnAt)
  const end = tail.indexOf('\n}')
  const body = end >= 0 ? tail.slice(0, end) : tail
  feIds = [...body.matchAll(/\bid:\s*'([a-z0-9_]+)'/g)].map((x) => x[1])
}
must(feIds.length > 0, '前端 overviewCards 没解析出任何 id（活性自检失败）')
must(
  feIds.length === beIds.length && feIds.every((id, i) => id === beIds[i]),
  `卡片 id 不一致：后端 [${beIds.join(', ')}] vs 前端 overviewCards [${feIds.join(', ')}]`,
)

const viewSrc = stripComments(fe('src/views/DashboardView.vue'))
const lm = viewSrc.match(/const CARD_LABEL:\s*Record<string,\s*string>\s*=\s*\{([\s\S]*?)\}/)
must(!!lm, 'DashboardView.vue 找不到 CARD_LABEL 定义')
const labelKeys = lm ? [...lm[1].matchAll(/(?:^|,)\s*([a-z0-9_]+)\s*:/g)].map((x) => x[1]) : []
must(labelKeys.length > 0, 'CARD_LABEL 解析为空（活性自检失败）')
must(
  labelKeys.length === beIds.length && beIds.every((id) => labelKeys.includes(id)),
  `CARD_LABEL 的 key 集合应与后端一致：后端 [${beIds.join(', ')}] vs 前端 [${labelKeys.join(', ')}]`,
)

if (errors.length) {
  for (const e of errors) console.error(`  ✗ ${e}`)
  console.error(`FAIL：概览卡片 id 跨端守卫未通过（${errors.length} 条）`)
  process.exit(1)
}
console.log(`  ✓ 后端 CARD_IDS = [${beIds.join(', ')}] 与前端 overviewCards / CARD_LABEL 一致`)
