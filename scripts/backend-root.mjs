#!/usr/bin/env node
/**
 * 跨仓源码守卫的「后端仓根」唯一事实源。
 *
 * 为什么不能写 `../forkpanel-backend`：两个仓在三种环境里的相对位置并不相同——
 *   · 本地：forkpanel/ 下两仓并列 ⇒ 后端仓是前端仓的兄弟目录；
 *   · 后端仓 CI：当前仓是 workspace 根，前端仓被检成「子目录」⇒ 后端仓是前端仓的**父目录**；
 *   · 前端仓 CI：当前仓是 workspace 根，后端仓被检成「子目录」。
 * 曾把兄弟目录写死在 check-terminal-nonce / check-expose-acme 里，后端仓 CI 便拼出
 * `.../forkpanel-backend/forkpanel-backend/...` 并 ENOENT（make guards 2/42 红）。
 *
 * 纪律：探测不到就**抛错**，绝不回退成空字符串或静默跳过——跨仓守卫扫空集会恒绿，
 * 比不跑更危险。显式给了 PANEL_BACKEND_ROOT 却指向错目录时同样判红，不悄悄回退，
 * 否则 CI 配置写错会被探测掩盖。
 */
import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FRONTEND_ROOT = fileURLToPath(new URL('..', import.meta.url))
const ENV_KEY = 'PANEL_BACKEND_ROOT'

/** 判定「这确实是后端仓根」的哨兵：全部都是跨仓守卫真正要读的文件。 */
export const BACKEND_SENTINELS = [
  'Cargo.toml',
  'crates/panel-api/src/middleware.rs',
  'deploy/expose-public.sh',
  'docs/api/openapi.yaml',
]

/** 四种布局的候选，按命中概率排序；第一个全哨兵命中的即为后端仓根。 */
export const BACKEND_CANDIDATES = [
  '../forkpanel-backend',
  '..',
  'forkpanel-backend',
  '../../forkpanel-backend',
]

function missing(root) {
  return BACKEND_SENTINELS.filter((rel) => !existsSync(join(root, rel)))
}

function describe(root) {
  const m = missing(root)
  return `${root}（缺 ${m.length ? m.join(', ') : '无'}）`
}

/** 返回已验证的后端仓绝对路径；找不到或 env 指错时抛 Error。 */
export function backendRoot() {
  const fromEnv = process.env[ENV_KEY]
  if (fromEnv) {
    const root = resolve(fromEnv)
    const m = missing(root)
    if (m.length) {
      throw new Error(
        `${ENV_KEY}=${fromEnv} 指向的不是后端仓根：缺 ${m.join(', ')}。` +
          '显式指定时不回退到候选探测，避免配置错误被静默掩盖。',
      )
    }
    return root
  }

  const tried = []
  for (const cand of BACKEND_CANDIDATES) {
    const root = isAbsolute(cand) ? cand : resolve(FRONTEND_ROOT, cand)
    tried.push(describe(root))
    if (missing(root).length === 0) return root
  }
  throw new Error(
    `找不到后端仓根，跨仓守卫不能静默跳过。已尝试：\n  ${tried.join('\n  ')}\n` +
      `请设 ${ENV_KEY} 指向后端仓根（CI 需检出两个仓）。`,
  )
}

/** 后端仓内某个相对路径的绝对路径。 */
export function backendFile(rel) {
  return join(backendRoot(), rel)
}

/** 守卫入口用：探测失败时打印一行人话再 exit 1，不把堆栈甩给 CI 日志。 */
export function backendRootOrExit(label) {
  try {
    return backendRoot()
  } catch (e) {
    console.error(`✗ ${label}：${e.message}`)
    process.exit(1)
  }
}
