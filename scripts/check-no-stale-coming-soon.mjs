/**
 * 过期「即将推出 / 尚未接入」文案守卫（2026-12-15 复盘 P1②）。
 *
 * 这些文案描述的是**能力未实现**，但项目里多处能力早已实装（用户管理、进程列表、
 * 软件包枚举、安全基线都是真实端点，USER_MANAGE / PROCESS_LIST 还是恒 yes 能力位）。
 * 用户看到「即将推出」会放弃使用或跑去终端手敲命令，是「能力位撒谎」的反向形态：
 * 能力已就绪却告诉用户没做。近期已把四处的过期文案改成如实描述，本守卫防止回潮。
 *
 * 判据：扫描 src 下所有 .vue 的用户可见文案，**不得出现**下表中的过期占位语。
 * 只扫模板段（剔 HTML 注释与 script），避免注释里解释历史时误伤。
 *
 * 恒绿防护：
 *   [1] 扫到的 .vue 数低于阈值 → 认为扫错目录，直接 fail；
 *   [2] 至少断言一个「哨兵」文件被扫描到（证明遍历真的发生）；
 *   [3] 命中即列文件:行号，不静默放过。
 * 若将来真有某个能力尚未实现需要提示，用 `ALLOW` 显式登记并写明理由与责任人。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(process.cwd(), 'src')
const MIN_FILES = 40
/** 已知存在的哨兵文件（相对 src），证明扫描不是空转。 */
const SENTINEL = 'views/UsersView.vue'

/** 过期占位文案模式（用户可见文本里不该再出现）。 */
const STALE = [
  /即将推出/,
  /尚未接入/,
  /尚在接入中/,
  /模块未实装/,
]

/** 显式豁免：键 = 相对 src 的路径，值 = 允许原因。当前为空。 */
const ALLOW = new Map()

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (name.endsWith('.vue')) out.push(p)
  }
  return out
}

/** 只取 <template> 段并剔 HTML 注释——注释里提到历史文案不算用户可见。 */
function templateOf(src) {
  const a = src.indexOf('<template>')
  const b = src.lastIndexOf('</template>')
  if (a < 0 || b < a) return ''
  return src.slice(a, b).replace(/<!--[\s\S]*?-->/g, '')
}

const files = walk(SRC)
if (files.length < MIN_FILES) {
  console.error(`  ✗ 只扫到 ${files.length} 个 .vue（期望 ≥${MIN_FILES}）：扫描目录或遍历失效？`)
  process.exit(1)
}
if (!files.some((f) => relative(SRC, f) === SENTINEL)) {
  console.error(`  ✗ 哨兵文件 ${SENTINEL} 未被扫描到：遍历失效`)
  process.exit(1)
}

let fail = 0
for (const f of files) {
  const rel = relative(SRC, f)
  if (ALLOW.has(rel)) continue
  const lines = templateOf(readFileSync(f, 'utf8')).split('\n')
  lines.forEach((line, i) => {
    for (const re of STALE) {
      if (re.test(line)) {
        console.error(`  ✗ ${rel}:${i + 1} 含过期占位文案「${line.trim().slice(0, 80)}」`)
        fail = 1
      }
    }
  })
}

if (fail) {
  console.error('FAIL：发现过期「即将推出 / 尚未接入」文案——能力已实装就该如实说明，不要谎称未做')
  process.exit(1)
}
console.log(`PASS：扫描 ${files.length} 个 .vue，无过期占位文案`)
