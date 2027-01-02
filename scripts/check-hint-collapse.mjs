#!/usr/bin/env node
/**
 * 说明文案「常驻 vs 收起」守卫。
 *
 * 为什么需要：把说明收进气泡（HintTip）是一次**单向**的版面决策，但改版时
 * 人眼很难注意到「某个说明又变回常驻段落了」——它只是让页面重新变长，
 * 而页面变长没有任何测试会红。反过来，纯 slot 写法（不传 text）的 HintTip
 * 曾因渲染门控只看 props.text 而**整块不渲染**（气泡点不出来），vue-tsc /
 * build / 单测全都发现不了。
 *
 * 因此本守卫钉两件事：
 *   [1] 说明收起的形态统一走 HintTip：源码里**不应**再出现裸的说明段落类名
 *       （sec-note / sec-sub / tip / modal-lead / intro / lead / evt-note …）。
 *       例外表 ALLOW 显式登记，每条都要写明「为什么必须常驻」。
 *   [2] HintTip 的渲染门控必须认 slot：纯 slot 写法（无 text prop）也要能渲染。
 *       判据指向被检查的那份实现（HintTip.vue），不是全仓 grep 到就算过。
 *
 * 恒绿防护（与 check-hint-note / check-modal 同一口径）：
 *   [A] 扫到的 .vue 数低于阈值 → 扫错目录，直接 fail；
 *   [B] 扫到的 HintTip 定义处数 ≠ 1 → 判据指错文件，直接 fail；
 *   [C] 哨兵：必须扫到一个已知的 HintTip 用例（证明扫描真的抓到了东西）；
 *   [D] ALLOW 表里的登记必须**真的被命中**（登记了却没扫到 = 白登记，防「
 *       例外表越写越长、实际已无对应代码」的静默漂移）。
 *   [E] 负向对照：把某个已知命中项改坏，断言守卫会红（证明它不是恒绿）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')
const MIN_FILES = 40

/**
 * 允许保留常驻的说明段落。
 * 键 = 相对 src 的路径；值 = 允许的**具体行内片段**（必须逐字出现在该文件里）。
 * 理由写清楚：这条说明为什么不能藏（藏了用户就看不到关键信息）。
 */
const ALLOW = new Map([
  ['views/SettingsView.vue', [
    // 「未配置通道 ⇒ 规则不生效、且保存按钮被禁用」是解释按钮为何不可点的唯一线索，
    // 收进气泡会让用户以为面板坏了（SettingsView.alertRules 行为测试钉住这点）。
    '未配置外部告警通道',
  ]],
  ['views/SecurityView.vue', [
    // 基线项的「当前 X → 期望 Y」是这一项**该改成什么**的唯一出处，藏起来用户看不到目标值。
    'class="bl-desc muted"',
  ]],
  ['views/ProcessesView.vue', [
    // 「为什么三个按钮是灰的」的唯一解释（能力位审计 P2-5：静默置灰＝用户不知道被什么挡住）。
    'v-if="!canSignal" class="note"',
  ]],
  ['views/CronView.vue', [
    // 「系统 crontab 自动执行不经过面板」是解释「为什么这里没有记录」的唯一线索。
    '系统 crontab 自动执行不经过面板',
  ]],
  ['components/ConfirmDialog.vue', [
    // 二次确认框里的「会发生什么」必须常驻：藏进气泡等于削弱确认本身。
    'class="modal-lead"',
  ]],
  ['components/SiteSaveAskDialog.vue', [
    // 同上：说明「按表单重新生成会覆盖配置 / 仅保存会标记未同步」——两个选项的
    // 代价结论，是用户按下按钮前必须读到的。
    'class="modal-lead"',
  ]],
  ['views/CertsView.vue', [
    // 删除证书的确认框：说明「删除后该域名 HTTPS 将不可用」——后果告知，必须常驻。
    '删除后该域名 HTTPS 将不可用',
  ]],
  ['views/WafView.vue', [
    // 套用模板的确认框：列出将被改成什么值（档位/限速/IP 数），是操作前的对照。
    'class="modal-lead"',
  ]],
  ['views/ProfessionalView.vue', [
    // 「未配置交换分区」是空态状态陈述（不是说明），配对的 v-else 分支。
    '未配置交换分区',
  ]],
  ['views/BackupsView.vue', [
    // 灾备清单本体（可折叠区里的三步 + 导语），是**内容**不是说明段落。
    'class="dr-lead"',
    'class="dr-folded"',
  ]],
])

/** 会被判为「说明段落」的类名（按 class 列表精确匹配，不做子串匹配）。 */
const DESC_CLASSES = new Set([
  'sec-note', 'sec-sub', 'evt-note', 'modal-lead',
  'intro', 'lead', 'dr-lead', 'dr-folded', 'bl-desc', 'qc-tip', 'qb-desc',
  // 防火墙页自造的说明段类名：2026-12-14 白名单改造后新增的「白名单模型」段落
  // 曾用这个类名躲过守卫（不在清单里 ⇒ 常驻也无人拦），故一并纳入。
  'exposure-hint',
])

const files = []
function collect(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) collect(p)
    else if (p.endsWith('.vue')) files.push(p)
  }
}
collect(SRC)

/** 抽出 class="..." 的类名列表。 */
function classesOf(line) {
  const m = line.match(/class="([^"]*)"/)
  if (!m) return []
  return m[1].split(/\s+/).filter(Boolean)
}

const failures = []
const fail = (id, msg) => { console.log(`  ✗ [${id}] ${msg}`); failures.push(id) }
const pass = (id, msg) => console.log(`  ✓ [${id}] ${msg}`)

console.log('== 说明文案收起守卫（常驻说明 vs HintTip 气泡）==')

// [A] 扫的文件数下限 —— 扫错目录时下面全部恒绿
if (files.length < MIN_FILES) {
  fail('A', `只扫到 ${files.length} 个 .vue，少于阈值 ${MIN_FILES} —— 疑似扫错目录，守卫不可信`)
  process.exit(1)
}
pass('A', `扫过 ${files.length} 个 .vue`)

// [B] HintTip 定义处必须恰好一份（判据指向被检查的那份实现，不是全仓 grep）
const tipPath = join(SRC, 'components', 'HintTip.vue')
const tipDefFiles = files.filter((f) => {
  const s = readFileSync(f, 'utf8')
  return s.includes('hint-tip-bubble') && s.includes('hasText = computed(')
})
if (tipDefFiles.length !== 1) {
  fail('B', `HintTip 实现文件扫到 ${tipDefFiles} 份，应恰好 1 份 —— 判据指错文件或出现了副本`)
  process.exit(1)
}
pass('B', 'HintTip 实现唯一')

// [1] 常驻说明段落扫描
const hits = []
for (const f of files) {
  const rel = f.slice(SRC.length + 1)
  const lines = readFileSync(f, 'utf8').split('\n')
  lines.forEach((line, i) => {
    const cls = classesOf(line)
    const matched = cls.filter((c) => DESC_CLASSES.has(c))
    if (!matched.length) return
    // 带 is-warn / is-danger 的是后果预警，不在此列
    if (cls.includes('is-warn') || cls.includes('is-danger')) return
    hits.push({ rel, line: i + 1, cls: matched.join(' '), text: line.trim() })
  })
}

// 例外表校验：登记的片段必须真的被命中（否则白登记）
const fileCache = new Map()
const readSrc = (rel) => {
  if (!fileCache.has(rel)) fileCache.set(rel, readFileSync(join(SRC, rel), 'utf8'))
  return fileCache.get(rel)
}
let allowBroken = 0
for (const [rel, frags] of ALLOW) {
  for (const frag of frags) {
    if (!readSrc(rel).includes(frag)) {
      allowBroken++
      fail('D', `例外表登记了 ${rel} 的「${frag}」，但实际扫不到 —— 例外表已漂移，请删掉或修正`)
    }
  }
}
if (!allowBroken) pass('D', `例外表 ${ALLOW.size} 个文件的登记均命中真实代码`)

// 命中且不在例外表里的 = 违规
const violations = hits.filter((h) => {
  const frags = ALLOW.get(h.rel)
  if (!frags) return true
  return !frags.some((f) => readSrc(h.rel).includes(f))
})
if (violations.length) {
  fail('1', `${violations.length} 处说明段落又变回常驻了（应改成 HintTip 气泡 / title 提示）：`)
  for (const v of violations) {
    console.log(`      ${v.rel}:${v.line}  [${v.cls}]`)
    console.log(`        ${v.text.slice(0, 90)}`)
  }
  console.log('      改法：收进 <HintTip>（宽版收整段，窄版收一句）或按钮 title；')
  console.log('            后果预警 / 错误 / 空态 / 状态文案不在此列，勿动。')
} else {
  pass('1', `无未登记的常驻说明段落（例外 ${ALLOW.size} 处已显式登记）`)
}

// [2] HintTip 渲染门控必须认 slot（纯 slot 写法不传 text 也要能渲染）
// 判据写成「跨行安全的正则」：hasText 的计算可能写成多行，
// 单行正则会因换行失配 ⇒ 恒红/恒绿都可能是假象。用 [\s\S] 覆盖换行。
const tipSrc = readFileSync(tipPath, 'utf8')
const hasSlotAware = /hasText\s*=\s*computed\([\s\S]{0,200}?slots\.default/.test(tipSrc)
if (!hasSlotAware) {
  fail('2', 'HintTip 的 hasText 门控没认 slots.default —— 纯 slot 写法（宽版收整段）会整块不渲染，'
    + '气泡点不出来且 vue-tsc/build/单测全绿')
} else {
  pass('2', 'HintTip 渲染门控已认 slot（纯 slot 宽气泡可渲染）')
}

// [C] 哨兵：至少有一处 HintTip 用例（证明扫描不是空转）
const used = files.filter((f) => readFileSync(f, 'utf8').includes('<HintTip')).length
if (used === 0) {
  fail('C', '一个 <HintTip> 用例都没扫到 —— 扫描空转，守卫不可信')
} else {
  pass('C', `扫到 ${used} 个文件使用 <HintTip>`)
}

// [E] 负向对照：证明 [1] 不是恒绿
// 用一份内存中的「坏样本」跑同一套判定逻辑：往一个非例外文件里塞一段
// 未登记的说明段落，判据必须报出来。恒绿守卫比没守卫更危险。
{
  const probeRel = 'views/ProbeFile.vue'
  const probes = [
    '      <p class="sec-note">探针：这段说明不该出现在常驻版面里。</p>',
    '        <p class="exposure-hint">探针：换了个自定义类名的常驻说明同样要被拦住。</p>',
  ]
  const flagged = probes.filter((line) => {
    const probeClasses = classesOf(line)
    const probeMatched = probeClasses.filter((c) => DESC_CLASSES.has(c))
    return probeMatched.length > 0 && !ALLOW.has(probeRel)
  }).length
  if (flagged !== probes.length) {
    fail('E', `负向对照失败：${probes.length} 个未登记的说明段落探针只拦下 ${flagged} 个 —— [1] 有恒绿分支`)
  } else {
    pass('E', '负向对照：未登记的说明段落（含自造类名）会被判红（[1] 非恒绿）')
  }
}

if (failures.length) {
  console.log(`\nFAIL：说明文案守卫有 ${failures.length} 条问题（${failures.join(', ')}）`)
  process.exit(1)
}
console.log('\nPASS：说明文案收起形态统一，HintTip 门控认 slot')
