/**
 * 生产代码禁裸 `Record<string, any>` 查询参数字典（2026-12-19 复盘 F1）。
 *
 * 背景：AuditView 的 filterParams 曾返回 `Record<string, any>`，于是把筛选键名
 * 拼错（actor→actior）vue-tsc 抓不到，筛选静默失效——用户拿导出的 CSV 与列表
 * 对不上，取证类页面这是最糟的一类不一致。类型层应只接受标量（`QueryParams`），
 * 字段名拼错即编译错误。审计页已改用 `QueryParams`，本守卫把基线钉在 0 防回潮。
 *
 * 判据：扫描 src 下生产 .vue / .ts（剔除 *.test.ts 与 src/test/），不得出现
 * `Record<string, any>` / `Record<string, unknown>` 之外的裸 any 字典写法。
 * 只盯字典形态，不误伤测试里刻意的 `as any` 转换与泛型约束。
 *
 * 恒绿防护：
 *   [1] 扫到的生产文件数低于阈值 → 判红（扫错目录）；
 *   [2] 必须扫到哨兵文件 AuditView.vue（证明遍历真的发生）；
 *   [3] 命中即列文件:行号，不静默放过。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(process.cwd(), 'src')
const MIN_FILES = 120
const SENTINEL = 'views/AuditView.vue'
const BANNED = /Record\s*<\s*string\s*,\s*any\s*>/g

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) {
      if (name === 'test') continue
      walk(p, out)
    } else if ((name.endsWith('.vue') || name.endsWith('.ts')) && !name.endsWith('.test.ts')) {
      out.push(p)
    }
  }
  return out
}

const files = walk(SRC)
if (files.length < MIN_FILES) {
  console.error(`✗ 只扫到 ${files.length} 个生产文件（阈值 ${MIN_FILES}）——扫错目录，判红`)
  process.exit(1)
}
if (!files.some((f) => relative(SRC, f) === SENTINEL)) {
  console.error(`✗ 哨兵 ${SENTINEL} 未被扫描——遍历未发生，判红`)
  process.exit(1)
}

let hits = 0
for (const f of files) {
  const src = readFileSync(f, 'utf8')
  // 剔注释：行注释与块注释里解释历史时的写法不算真实代码
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  let m
  while ((m = BANNED.exec(code)) !== null) {
    const line = code.slice(0, m.index).split('\n').length
    console.error(`✗ ${relative(SRC, f)}:${line} 出现 ${m[0]}——改用 QueryParams 具体类型`)
    hits++
  }
  BANNED.lastIndex = 0
}

if (hits > 0) {
  console.error(`FAIL：${hits} 处裸 any 参数字典`)
  process.exit(1)
}
console.log(`PASS：${files.length} 个生产文件零 Record<string, any>（含哨兵 ${SENTINEL}）`)
