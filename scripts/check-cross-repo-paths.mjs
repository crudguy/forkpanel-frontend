#!/usr/bin/env node
/**
 * 跨仓守卫的「后端仓根目录」接线守卫。
 *
 * 为什么需要：本地是两仓并列，后端仓 CI 把前端仓检成子目录，前端仓 CI 又只检出
 * 自己。把后端仓写死成前端仓的兄弟目录后，后端仓 CI 会拼出
 * `.../forkpanel-backend/forkpanel-backend/...` 直接 ENOENT（make guards 曾 2/42 红）；
 * 前端仓 CI 则压根没有后端仓，跨仓守卫只能 describe.skip 恒绿。两种退化都不会被
 * tsc / build / 单测发现。
 *
 * 判据全部指向**本仓内**的真实文件（不读对方仓内容做断言）：跨仓 CI 检出的是对方仓
 * main 分支，未 push 的改动在那边还看不到，拿它当判据只会制造假红。
 *
 * ⚠ 恒绿纪律：扫描式判据先钉「定义处恰好 1 处」+「实际扫描文件数 ≥40」，
 *   再断言别处为 0；探测活性自检用 backendRoot() 真去验证四个哨兵文件。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  backendRootOrExit,
  BACKEND_SENTINELS,
  BACKEND_CANDIDATES,
} from './backend-root.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
const errors = []
const must = (ok, msg) => { if (!ok) errors.push(msg) }

/** 剔 // 行注释与 /* *\/ 块注释；进字符串态时不误判里面的 // 。 */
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

/** 被禁的是「引号包裹的兄弟目录路径」；候选里的 '../../...' 不算命中。 */
function bannedCount(s) {
  return (s.match(/['"]\.\.\/forkpanel-backend['"]/g) ?? []).length
}

/** cron 三头守卫曾写死三级上跳路径；拼接避免本文件自身被判据命中。 */
function bannedThreeUp(s) {
  return s.includes('../../../' + 'forkpanel-backend')
}

// ── ① 探测活性：当前布局必须真能定位到后端仓，且四个哨兵都在 ──────────
const BE = backendRootOrExit('跨仓路径守卫')
for (const rel of BACKEND_SENTINELS) {
  must(existsSync(join(BE, rel)), `后端仓哨兵缺失：${rel}（探测到了 ${BE} 却读不到文件）`)
}
must(BACKEND_SENTINELS.length === 4, '哨兵数量被改动：删哨兵会让错目录冒充后端仓')

// ── ② 四种布局的候选都必须保留，少一种就有一端 CI 退化 ──────────────────
for (const [cand, why] of [
  ['../' + 'forkpanel-backend', '本地两仓并列'],
  ['..', '后端仓 CI：前端仓是后端仓的子目录'],
  ['forkpanel-backend', '前端仓 CI：后端仓是本仓的子目录'],
  ['../../' + 'forkpanel-backend', '更深一层嵌套的 checkout'],
]) {
  must(BACKEND_CANDIDATES.includes(cand), `候选缺 ${cand}（${why}）`)
}
must(BACKEND_CANDIDATES.length === 4, '候选数量被改动：请同步复核四种 checkout 布局')

const mod = stripComments(read('scripts/backend-root.mjs'))
for (const [anchor, why] of [
  ['PANEL_BACKEND_ROOT', '显式 env 入口'],
  ['BACKEND_SENTINELS', '哨兵表'],
  ['BACKEND_CANDIDATES', '候选表'],
  ['existsSync', '真实文件校验'],
  ['process.env[ENV_KEY]', 'env 优先分支'],
  ['if (m.length)', 'env 指错时不静默回退'],
  ['throw new Error', '探测失败 fail-closed'],
  ['backendRootOrExit', '守卫入口友好报错'],
]) {
  must(mod.includes(anchor), `backend-root.mjs 缺 ${anchor}（${why}）`)
}

// ── ③ 两个跨仓守卫必须走公共探测模块 ───────────────────────────────────
for (const name of ['check-terminal-nonce.mjs', 'check-expose-acme.mjs']) {
  const s = stripComments(read(`scripts/${name}`))
  must(s.includes("from './backend-root.mjs'"), `${name} 未 import 公共探测模块`)
  must(/backendRootOrExit\(/.test(s), `${name} 未调用 backendRootOrExit`)
  must(/\bbe\('/.test(s), `${name} 没有后端仓读取入口 be('...')`)
}

// ── ③b 跨仓读取失败必须可诊断，不许退回 ENOENT 堆栈 ─────────────────────
// 前端仓 CI 检出的是后端仓 main；本仓新判据若读后端新文件，后端提交未 push 时
// 就是旧树。此时**判红是对的**（缺文件＝扫描前提不成立），但失败原因必须直接
// 点明版本落后与推送顺序，否则用户只看到一段 Node 堆栈，会当成偶发抖动重试。
const acmeGuard = stripComments(read('scripts/check-expose-acme.mjs'))
must(acmeGuard.includes('beOrExit'), 'check-expose-acme.mjs 缺后端仓读取的 fail-closed 包装')
must(acmeGuard.includes('版本落后'), 'check-expose-acme.mjs 缺「后端仓版本落后」诊断')
must(acmeGuard.includes('先推送后端仓'), 'check-expose-acme.mjs 缺跨仓发布顺序指引')

// ── ④ 硬编码路径：定义处恰好 1 处，别处 0 处 ────────────────────────────
// 自身排除：本文件的注释与正则会提到该片段；下面的「扫描数 ≥40」补上活性。
const files = readdirSync(join(ROOT, 'scripts'))
  .filter((f) => f.endsWith('.mjs') && f !== 'check-cross-repo-paths.mjs')
must(files.length >= 40, `扫描活性自检：scripts 下只找到 ${files.length} 个 .mjs（期望 ≥40）`)
const defined = bannedCount(mod)
must(defined === 1, `backend-root.mjs 候选定义处应恰好 1 处，实际 ${defined}`)
const leaked = []
for (const f of files) {
  if (f === 'backend-root.mjs') continue
  const n = bannedCount(stripComments(read(`scripts/${f}`)))
  if (n > 0) leaked.push(`${f}:${n}`)
}
must(leaked.length === 0, `别处又写死了后端仓兄弟目录：${leaked.join(', ')}`)

// ── ⑤ 前端仓 CI 必须真的检出后端仓并显式给出根目录 ─────────────────────
// ⭐ 单向 pin 裁决（2026-12-18 方案 B）：后端→前端方向按后端仓的
// frontend-pin.txt 钉死版本；前端 CI 直接读后端 main（跨仓守卫最坏是
// 「版本落后」被 check-expose-acme 可诊断判红，不伪装成源码缺陷）。
const ci = read('.github/workflows/ci.yml')
must(/repository:\s*crudguy\/forkpanel-backend/.test(ci), '前端仓 CI 未检出后端仓（跨仓守卫会 describe.skip 恒绿）')
must(/path:\s*forkpanel-backend\s*$/m.test(ci), '前端仓 CI 检出路径不是 workspace 子目录 forkpanel-backend')
// 只认 env 块里的真实赋值：注释里提到同名变量不算数，否则删掉 env 行仍恒绿。
must(/^\s+PANEL_BACKEND_ROOT:\s*\$\{\{\s*github\.workspace\s*\}\}\/forkpanel-backend\s*$/m.test(ci),
  '前端仓 CI 未给 make check 传 PANEL_BACKEND_ROOT（或指错了目录）')
// ⭐ 单向 pin 纪律：前端仓不得重新引入 backend-pin.txt / ref: ${{ …outputs.sha }}
// 双向 pin 在数学上追不上对方「绝对最新 HEAD」（更新 pin 本身产生新提交 ⇒ 死循环），
// 单向钉死已消除环。一旦 pin 文件或 pin 步骤回潮，直接判红。
must(!existsSync('ci/backend-pin.txt'),
  'ci/backend-pin.txt 回潮：单向 pin 裁决已删除前端→后端 pin，不得重新引入（否则双向 pin 死循环）')
const backendCheckout = ci.split(/(?=^\s*- name:)/m)
  .find((b) => /repository:\s*crudguy\/forkpanel-backend/.test(b)) ?? ''
must(/uses:\s*actions\/checkout/.test(backendCheckout), '前端仓 CI 找不到检出后端仓的 step')
if (backendCheckout) {
  const refLine = backendCheckout.match(/^\s+ref:\s*(\S+)/m)?.[1] ?? ''
  must(refLine === 'main' || refLine === '',
    `前端仓 CI 后端 checkout ref 必须为 main 或缺省，实得 ${JSON.stringify(refLine)}——不得写死其它 ref`
      + '（单向 pin 裁决：前端 CI 直接读后端 main）')
}

// ── ⑥ 守卫存在 ≠ 守卫在跑 ──────────────────────────────────────────────
const runner = read('scripts/run-ui-guards.mjs')
must(runner.includes("  'check-cross-repo-paths.mjs',"), '本守卫未挂进 UI_GUARDS 清单')

// ── ⑦ 前端单测里的三头守卫同样不许整层跳过 ─────────────────────────
const cron = stripComments(read('src/views/CronView.threeHeads.guard.test.ts'))
must(cron.length > 1000, `cron 三头守卫剔注释后只剩 ${cron.length} 字符（扫描前提不成立）`)
must(cron.includes("from '../../scripts/backend-root.mjs'"), 'cron 三头守卫未走公共探测模块')
must(!cron.includes('describe' + '.skip'), 'cron 三头守卫仍会整层跳过（跳过被计成通过）')
must(!cron.includes('const available'), 'cron 三头守卫仍用 available 开关跳过')
must(!bannedThreeUp(cron), 'cron 三头守卫仍写死三级上跳的跨仓路径')
must(existsSync(join(ROOT, 'scripts/backend-root.d.mts')),
  '缺 .mjs 类型声明，vue-tsc 会在 import 处报 TS7016')

if (errors.length) {
  for (const e of errors) console.error(`  ✗ ${e}`)
  console.error(`FAIL：跨仓路径守卫 ${errors.length} 项未通过`)
  process.exit(1)
}
console.log('== 跨仓守卫路径接线守卫 ==')
console.log(`  ✓ [1] 探测命中 ${BE}，四个哨兵齐全`)
console.log('  ✓ [2] 四种 checkout 布局候选齐全，env 优先且失败 fail-closed')
console.log('  ✓ [3] 两个跨仓守卫均走公共探测模块')
console.log('  ✓ [3b] 跨仓读取失败给出版本落后诊断，不退回 ENOENT 堆栈')
console.log(`  ✓ [4] 扫描 ${files.length} 个脚本：定义处 1 处、别处 0 处硬编码`)
console.log('  ✓ [5] 前端仓 CI 检出后端仓并显式传根目录；本守卫已挂进清单')
console.log('  ✓ [6] cron 三头守卫改走同一探测，不再整层跳过')
console.log('PASS：本地 / 后端仓 CI / 前端仓 CI 三种布局均可定位后端仓')
