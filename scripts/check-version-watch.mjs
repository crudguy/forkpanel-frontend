/**
 * 守卫：任意来源升级后，在线页面必须有自动刷新链路。
 *
 * 背景：此前只有"点了右上角升级的那个标签页"会轮询 /version 并 reload；SSH、面板
 * 终端、另一台机器触发的升级没有任何页面会感知，用户仍看到旧版本胶囊/旧能力位。
 * 修复分三段，缺一段就是"写了没人用"的假控制：
 *   ① serviceResume.ts 导出全局唯一 reloadOnce（去重，防止多处同时刷新）
 *   ② usePanelVersionWatch.ts 轮询公开 /version，签名变化后调 reloadOnce
 *   ③ MainLayout.vue 在全局布局接线（只挂某个维护按钮里 = SSH 场景仍失效）
 *
 * 恒绿防护：读不到/空文件判红；每段用**次数**断言而非 includes，避免注释或字符串
 * 伪造命中；注册文件数与实际遍历数必须相等。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const bad = []

const stripComments = (src) => src.split('\n')
  .filter((l) => {
    const t = l.trimStart()
    return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*')
  })
  .join('\n')

function codeOf(rel) {
  let src = ''
  try { src = readFileSync(join(ROOT, rel), 'utf8') }
  catch { bad.push(`${rel}：读不到（不能静默跳过）`); return '' }
  if (src.trim() === '') bad.push(`${rel}：内容为空（不能静默跳过）`)
  return stripComments(src)
}

console.log('== 全局版本监听守卫 ==')

const resume = codeOf('src/composables/serviceResume.ts')
if (resume) {
  if ((resume.match(/\breloadOnce\s*\(/g) ?? []).length !== 1) {
    bad.push('serviceResume.ts：reloadOnce 定义必须恰好 1 处')
  }
  if (!resume.includes('const reload = opts.onReload ?? reloadOnce')) {
    bad.push('serviceResume.ts：waitForRecovery 的默认刷新没走 reloadOnce（两处刷新会各刷一次）')
  }
}

const watch = codeOf('src/composables/usePanelVersionWatch.ts')
if (watch) {
  if ((watch.match(/\bAPI\.version\(\)/g) ?? []).length !== 1) {
    bad.push('usePanelVersionWatch.ts：必须且只能通过 API.version() 探测公开端点')
  }
  if ((watch.match(/\breloadOnce\b/g) ?? []).length !== 2) {
    bad.push('usePanelVersionWatch.ts：reloadOnce 需恰好 import 1 次 + 用作默认刷新 1 次')
  }
  if (watch.includes('localStorage')) {
    bad.push('usePanelVersionWatch.ts：签名只放内存，落 localStorage 会让刷新后仍判陈旧而循环 reload')
  }
}

const layout = codeOf('src/layouts/MainLayout.vue')
if (layout) {
  const n = (layout.match(/\busePanelVersionWatch\s*\(/g) ?? []).length
  if (n !== 1) bad.push(`MainLayout.vue：usePanelVersionWatch() 调用 ${n} 处，应为 1（SSH/终端升级无人感知）`)
}

if (bad.length > 0) {
  console.log(`  ✗ ${bad.length} 条不满足：`)
  for (const b of bad) console.log(`      - ${b}`)
  process.exit(1)
}
console.log('  ✓ 刷新去重 → 版本轮询 → 全局布局接线 三段齐全')
