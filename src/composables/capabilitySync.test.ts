import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

// ── 能力位置灰点守卫（二轮审计 P1-22）──
//
// 背景：`auth.supported(CAP.X)` 是前端「单方面的承诺」——后端没有同口径的 501
// 时，适配器一旦改判（新平台缺 procfs / caddy render 实装 / 包管理器变化），
// 前端静默置灰而后端照常服务，用户白白用不上已能用的功能。caddy 那一组早有
// 渲染守卫（caddy_render_emits_none_of_the_fields_frontend_greys_out），
// 其余置灰点零覆盖——本文件补上「前端这一半」：
// 置灰点不许被静默删掉（删了＝用户点到 501），也不许多（重复接线会漂移）。
//
// 后端那一半由 `capability_gates_census`（panel-api/src/routes.rs 测试）
// 按文件钉门控次数；两侧合起来才是完整的「置灰 ⇔ 501」同步不变量。
//
// 判据指向被检查的那一份：各文件生产段，剔注释行（//、*、/*、<!--）——
// 不断注释就会被自己的注释绊倒（注释里写着要实现什么，断言恒真）。

/** 读生产段：剔注释行与空行，trim 后拼接（ needle 不依赖缩进）。 */
function prod(rel: string): string {
  const raw = readFileSync(new URL(rel, import.meta.url), 'utf8')
  return raw
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('//') && !l.startsWith('*') && !l.startsWith('/*') && !l.startsWith('<!--'))
    .join('\n')
}

/** 断言 needle 恰好出现 want 次（少＝接线被删，多＝重复接线/写法漂移）。 */
function exactly(prod: string, needle: string, want: number, who: string) {
  const got = prod.split(needle).length - 1
  expect(got, `${who}：\`${needle}\` 应恰好出现 ${want} 次，实际 ${got} 次`).toBe(want)
}

describe('useSiteCaps 置灰点（P1-22：webSupported / sslSupported / canReload / canCreate）', () => {
  const p = prod('../composables/useSiteCaps.ts')

  it('webSupported 读 WEBSERVER_MANAGE（建站/下发/重载的共同前提）', () => {
    exactly(p, 'auth.supported(CAP.WEBSERVER_MANAGE)', 1, 'useSiteCaps.webSupported')
  })

  it('sslSupported / selfSignedSupported 分别读 ACME 与自签两个独立位', () => {
    exactly(p, 'auth.supported(CAP.SSL_ACME)', 1, 'useSiteCaps.sslSupported')
    exactly(p, 'auth.supported(CAP.SSL_SELFSIGNED)', 1, 'useSiteCaps.selfSignedSupported')
  })

  it('sslReady 三条前提经 sslGate 判定，四项事实一个不少', () => {
    // 判据已下沉到 composables/sslGate.ts（证书页复用同一份），本文件只钉**接线**：
    // 四项事实必须都从本文件的 computed 传进去——少传一项等于把某个前提静默丢弃，
    // 而判据本身（底座 && (ACME||自签) && 权限）由 sslGate.test.ts 的 6 条行为测试
    // 覆盖，含「改坏判据必须变红」的负向对照，无需再抄一份表达式文本。
    exactly(p, 'sslGate({', 1, 'useSiteCaps.sslGate 调用')
    for (const fact of ['webSupported', 'sslSupported', 'selfSignedSupported', 'canSsl']) {
      exactly(p, `${fact}: ${fact}.value,`, 1, `useSiteCaps 传给 sslGate 的 ${fact}`)
    }
    // ready / hint 必须取判据结果，不能在本文件另写一份
    exactly(p, 'sslState.value.ready', 1, 'useSiteCaps.sslReady')
    exactly(p, 'sslState.value.hint', 1, 'useSiteCaps.sslHint')
  })

  it('canReload 与 canCreate 都要求底座在位（后端同口径 501）', () => {
    exactly(p, 'webSupported.value && canManage.value', 2, 'useSiteCaps.canReload/canCreate')
  })
})

describe('整页置灰点（P1-22：后端无同口径 501 时置灰即单方面承诺）', () => {
  it('ProcessesView 整页置灰读 PROCESS_LIST（后端 processes::list 已补门）', () => {
    exactly(prod('../views/ProcessesView.vue'), 'supported(CAP.PROCESS_LIST)', 1, 'ProcessesView')
  })

  it('DatabasesView 两处（load 早退 + 整页置灰）都读 DBMS_MANAGE（后端 14 个 handler 已补门）', () => {
    // 第二处来自 load() 的能力位早退（与 FirewallView load() 同款）：能力位 no 时
    // 连 /db/connections 与 /db/engines 都不发，避免吃 501(10009)。
    exactly(prod('../views/DatabasesView.vue'), 'supported(CAP.DBMS_MANAGE)', 2, 'DatabasesView')
  })

  it('ContainersView 两处（整页 + 进容器终端 canExec）都读 CONTAINER_MANAGE', () => {
    // 第二处来自「进容器」终端的 canExec：除权限外还要 daemon 可达（ca3942d / e70fcc2）。
    // 钉 2 不是放宽：少一处＝门控被删，多一处＝重复接线，exactly 仍精确包裹。
    exactly(prod('../views/ContainersView.vue'), 'supported(CAP.CONTAINER_MANAGE)', 2, 'ContainersView')
  })

  it('CronView 两处（脚本早退 + 模板空态）都读 SCHEDULER_MANAGE', () => {
    exactly(prod('../views/CronView.vue'), 'supported(CAP.SCHEDULER_MANAGE)', 2, 'CronView')
  })

  it('ExposeWizardView 整页置灰读 EXPOSE_MANAGE（后端 apply/remove 双侧已接 ensure_supported）', () => {
    exactly(prod('../views/ExposeWizardView.vue'), 'supported(CAP.EXPOSE_MANAGE)', 1, 'ExposeWizardView')
  })
})

// 二轮审计 P2-5：按钮级置灰点。
// 与整页置灰不同，这里只收掉三个操作按钮——进程列表来自 /proc（人人可读），
// 发信号才要 euid 0，两者是不同能力。因此这里钉三层：
// 读哪一位 / 三个按钮都受它约束 / 置灰时给出原因（静默置灰＝用户不知道为什么不能点）。
describe('按钮置灰点（P2-5：PROCESS_SIGNAL 与 PROCESS_LIST 分流）', () => {
  const p = prod('../views/ProcessesView.vue')

  it('三个信号按钮读的是 PROCESS_SIGNAL + system.manage（后端双门）', () => {
    exactly(p, "enabled(CAP.PROCESS_SIGNAL, 'system.manage')", 1, 'ProcessesView.canSignal')
  })

  it('三个按钮全部受 canSignal 约束（漏一个＝那一路仍可点、点了吃 501）', () => {
    exactly(p, ':disabled="!canSignal || busy === p.pid || p.pid <= 1"', 3, 'ProcessesView 信号按钮')
  })

  it('不支持时给出原因说明，而不是静默置灰', () => {
    exactly(p, 'v-if="!canSignal" class="note"', 1, 'ProcessesView 信号能力说明')
  })
})
