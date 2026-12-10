#!/usr/bin/env node
/**
 * 跨仓配套版本 pin 守卫：前端 CI 必须按 `ci/backend-pin.txt` 检出后端仓，
 * 不能取后端 main 的移动靶。
 *
 * 为什么需要：2026-12-10 前端 push 比后端早 21 秒，CI 检到尚未更新的后端 main，
 * `check-terminal-nonce.mjs` 把「版本落后」报成「CSP 源码缺 unsafe-inline」——
 * 一条纯 CI 时序问题耗掉一轮排查。pin 把「本提交配套的后端提交」写成仓库内的
 * 事实源，CI 从此可复现；注释或口头约定「先推 X 再推 Y」挡不住时序抖动。
 *
 * 纪律：改了后端源码且前端跨仓守卫依赖它时，必须在**同一条前端提交**里更新
 * `ci/backend-pin.txt`（取后端新提交的完整 SHA），否则 CI 仍读旧后端。
 * 更新命令：`git -C ../forkpanel-backend rev-parse HEAD > ci/backend-pin.txt`
 *
 * 这里只验「CI 真的按 pin 检出」这一层；pin 指向的源码是否配套由三个跨仓守卫
 * （terminal-nonce / expose-acme / cross-repo-paths）自己判，把版本落后变成
 * 可诊断的失败，而不是伪装成源码缺陷。
 */
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PIN_REL = 'ci/backend-pin.txt'
const pinPath = join(ROOT, PIN_REL)
const ciPath = join(ROOT, '.github/workflows/ci.yml')

let fail = 0
const ok = (m) => console.log(`  ✓ ${m}`)
const bad = (m) => { console.error(`  ✗ ${m}`); fail = 1 }
const read = (p) => existsSync(p) ? readFileSync(p, 'utf8') : ''

console.log('== 跨仓 pin：前端 CI 按配套后端提交检出 ==')

if (!existsSync(pinPath)) {
  bad(`缺少 ${PIN_REL}——CI 无配套版本可读，不能退回 main`)
} else {
  const raw = read(pinPath)
  const lines = raw.split(/\r?\n/).filter((l) => l.trim())
  if (lines.length !== 1) {
    bad(`${PIN_REL} 必须恰好一行 SHA，实得 ${lines.length} 行`)
  } else if (!/^[0-9a-f]{40}$/.test(lines[0].trim())) {
    bad(`${PIN_REL} 必须是 40 位小写 hex 完整 SHA，实得 ${JSON.stringify(lines[0])}`)
  } else if (/^0+$/.test(lines[0].trim())) {
    bad(`${PIN_REL} 是全 0 占位符，没有指向任何提交`)
  } else {
    ok('pin 文件存在且是单个完整提交 SHA')
  }
}

const ci = read(ciPath)
if (!ci) {
  bad('.github/workflows/ci.yml 不存在或为空——提取前提不成立')
} else {
  // 活性自检：必须在**检出后端的那个 step** 里出现 ref，且值来自 pin 读取步骤。
  // 只 grep「有 ref:」会把脚本里注释掉的示例或别处的 ref 当真。
  const checkout = ci.split(/(?=^\s*- name:)/m).find((b) =>
    /repository:\s*crudguy\/forkpanel-backend/.test(b) && /uses:\s*actions\/checkout/.test(b))
  if (!checkout) {
    bad('前端 CI 找不到检出后端仓的 step（跨仓守卫会 ENOENT）')
  } else {
    const m = checkout.match(/ref:\s*\$\{\{\s*steps\.([a-z0-9_]+)\.outputs\.sha\s*\}\}/)
    if (!m) {
      bad('后端 checkout 未用 `ref: ${{ steps.<id>.outputs.sha }}`——仍在取 main 移动靶')
    } else {
      ok(`后端 checkout 按 pin 步骤 ${m[1]} 的 sha 检出`)
      const readStep = ci.split(/(?=^\s*- name:)/m).find((b) =>
        new RegExp(`id:\\s*${m[1]}\\s*$`, 'm').test(b))
      if (!readStep || !readStep.includes(PIN_REL) || !readStep.includes('GITHUB_OUTPUT')) {
        bad(`步骤 ${m[1]} 未从 ${PIN_REL} 读值并写入 GITHUB_OUTPUT——ref 可能指向空值`)
      } else {
        ok(`步骤 ${m[1]} 的 sha 确实来自 ${PIN_REL}`)
      }
    }
    if (/ref:\s*(main|master)\s*$/m.test(checkout)) {
      bad('后端 checkout 仍硬编码 main/ref 分支名')
    }
  }
  if (!/PANEL_BACKEND_ROOT:\s*\$\{\{\s*github\.workspace\s*\}\}\/forkpanel-backend/.test(ci)) {
    bad('CI 未给 make check 传 PANEL_BACKEND_ROOT（既有跨仓入口被拆）')
  } else {
    ok('PANEL_BACKEND_ROOT 仍指向 pin 检出的子目录')
  }
}

if (fail) {
  console.error('FAIL：跨仓 pin 守卫未通过')
  process.exit(1)
}
console.log('PASS：前端 CI 按配套后端提交检出，版本落后不会再伪装成源码缺陷')
