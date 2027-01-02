/**
 * 「等面板/机器恢复」必须走共用实现守卫（Q-09）
 *
 * 背景：升级、重装、重启面板、重启系统这四处的等待逻辑骨架完全一样（睡一会儿 →
 * 探一次 /version → 判断够不够格刷新 → 到点提示），差异只在「多久探一次」「什么算
 * 恢复」「超时复位什么」。此前顶栏（`TopbarMaintenance.vue`）与设置页
 * （`SettingsView.vue`）各写一份，其中 `waitForUpgrade`、`waitForRestart` 两份**逐字
 * 相同**——改超时或改判据时漏一处，两边行为就分叉，且这种分叉只在"刚好在另一个页面
 * 操作"时才看得见。
 *
 * 现在已抽到 `src/composables/serviceResume.ts`（`isRecovered` 纯判据 +
 * `waitForRecovery` 轮询骨架）。本守卫钉的**不是**那份实现（它有 21 条行为单测），
 * 而是「调用方不许再各写一份」，以及「判据语义不许在调用方被降级」。
 * 设置页入口移除后（2026-12-11），唯一调用方是 TopbarMaintenance.vue。
 *
 * 为什么判据要在调用方钉：`after-down`（重启系统）要求**先见过断连**才算恢复，
 * 若被顺手改成 `any-response`（能应答就算恢复），那么 reboot 因权限不足根本没生效时
 * 页面也会立刻刷新、显示一切正常——用户以为机器重启过了。单测挡不住这种改动：
 * 单测验的是 `isRecovered` 本身，而这里错的是"哪个场景传哪个 rule"。
 *
 * 恒绿防护：
 *  [1] 登记文件读不到 / 为空 → fail（不静默跳过）
 *  [2] 全部登记文件里 `waitForRecovery(` 的总数必须等于登记条数之和，否则说明
 *      调用被删/被改名，规则正则已失效 → fail（"空集恒真"防护）
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

// 登记表：每处维护操作 = 一行判据形态。新增维护操作时**必须**在这里加一行，
// 否则 [2] 的总数对不上（刻意如此：漏登记会当场变红，而不是悄悄放行）。
const TARGETS = [
  {
    file: 'src/components/TopbarMaintenance.vue',
    // 升级 / 重装 → version-changed；重启面板与重启系统 → 都是 after-down
    // （2026-12-19 复盘 P2：重启面板原用 any-response，restart job 失败、旧进程仍应答
    //  会被误判成已恢复并刷新页面；现与系统重启同口径「先见断连再算恢复」，故 after-down 两处）
    kinds: ['version-changed', 'after-down', 'after-down'],
  },
  // 2026-12-11：设置页的「检查更新 / 执行升级 / 重启面板」已移除，统一到右上角。
  {
    // 一键安装 Docker 完成后自动加组 → 重启面板，等待面板恢复后刷新直接进入容器页
    file: 'src/views/ContainersView.vue',
    kinds: ['after-down'],
  },
]

const TOTAL = TARGETS.reduce((n, t) => n + t.kinds.length, 0)
const bad = []
let callsSeen = 0

/**
 * 剔掉整行注释再计数。
 * 否则「文件头解释这里为什么选 version-changed」这种说明会把 `kind: '...'`
 * 的计数从 1 变成 2，守卫恒红——而它的本意是钉「代码里有几处调用」。
 * （同理：注释掉的调用也不该算数。）
 */
const codeOnly = (src) => src.split('\n')
  .filter((l) => {
    const t = l.trimStart()
    return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*')
  })
  .join('\n')

console.log('== 「等面板恢复」共用实现守卫 ==')

for (const t of TARGETS) {
  let src = ''
  try {
    src = readFileSync(join(ROOT, t.file), 'utf8')
  } catch {
    bad.push(`${t.file}：读不到（不能静默跳过）`)
    continue
  }
  if (src.trim() === '') {
    bad.push(`${t.file}：内容为空（不能静默跳过）`)
    continue
  }

  const code = codeOnly(src)

  if (!/\bwaitForRecovery\b/.test(code)) {
    bad.push(`${t.file}：没有 import/调用共用实现 waitForRecovery（又自己写了一份等待？）`)
    continue
  }

  const calls = code.match(/\bwaitForRecovery\s*\(/g)?.length ?? 0
  callsSeen += calls
  if (calls !== t.kinds.length) {
    bad.push(`${t.file}：waitForRecovery 调用 ${calls} 处，登记 ${t.kinds.length} 处——数量不符（漏登记或漏接）`)
  }

  // 每处判据形态的出现次数必须与登记表一致（同形态可登记多次，如重启面板与系统重启
  // 共用 after-down）：少一次 = 语义被合并，多一次 = 新加的调用没登记到本表。
  const expected = new Map()
  for (const kind of t.kinds) expected.set(kind, (expected.get(kind) ?? 0) + 1)
  for (const [kind, want] of expected) {
    const re = new RegExp(`kind:\\s*'${kind}'`, 'g')
    const n = code.match(re)?.length ?? 0
    if (n !== want) bad.push(`${t.file}：判据 '${kind}' 出现 ${n} 次，应为 ${want} 次（语义被合并或漏登记）`)
  }

  // 自写的刷新 / 等待一律不许：这就是"各写一份"重新长出来的形态。
  const SELF = [
    ['location.reload', /\blocation\.reload\b/],
    ['自写轮询 setTimeout', /\bsetTimeout\s*\(/],
    ['自写超时 Date.now', /\bDate\.now\s*\(/],
  ]
  for (const [name, re] of SELF) {
    if (re.test(code)) {
      bad.push(`${t.file}：出现${name}——等待/刷新必须走 serviceResume，不要在本文件里重写`)
    }
  }
}

if (callsSeen !== TOTAL) {
  bad.push(`全部登记文件里 waitForRecovery 调用共 ${callsSeen} 处，登记表合计 ${TOTAL} 处——规则正则可能已失效，守卫不可信`)
}

// [3] 逻辑搬进 composable 后，调用方必须真的接线：
// 被登记文件里写对了、页面却没用上，等于没做（本项目「假控制」的同族失败）。
const WIRED = [
  { file: 'src/views/SettingsView.vue', needle: 'useMaintenance(', why: '公网 IP 核准（升级/重启已移至右上角）' },
]
for (const w of WIRED) {
  let src = ''
  try {
    src = readFileSync(join(ROOT, w.file), 'utf8')
  } catch {
    bad.push(`${w.file}：读不到（不能静默跳过）`)
    continue
  }
  if (!src.includes(w.needle)) {
    bad.push(`${w.file}：未接入 ${w.needle}——${w.why}逻辑抽走了却没接线`)
  }
}

if (bad.length > 0) {
  console.log(`  ✗ ${bad.length} 条不满足：`)
  for (const b of bad) console.log(`      - ${b}`)
  console.log('    改法：见 src/composables/serviceResume.ts 文件头；判据形态按场景选，不要"统一"成一个。')
  process.exit(1)
}

console.log(`  ✓ [1] ${TARGETS.length} 个文件共 ${callsSeen} 处等待全部走共用实现`)
console.log('  ✓ [2] 判据形态与登记表 1:1，无自写刷新/轮询')
