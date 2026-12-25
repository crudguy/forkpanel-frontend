#!/usr/bin/env node
/**
 * 公网访问「一次开启全自动」跨仓接线守卫。
 *
 * 为什么需要：这条链横跨脚本、panel-os（路径与 certbot argv）、panel-api
 * （handler + 共享编排）、panel-cli、前端向导、两份 openapi、types.ts、部署文档。
 * 任一处漂移都不会被 tsc / build / 单测抓到：
 *   · 脚本 CERT_DIR 与 paths::expose_cert_dir() 不一致 ⇒ CA 证书写到 A 处，
 *     nginx 却从 B 处读，签发「成功」但浏览器仍看到自签告警；
 *   · 前端删掉 no_tls 下发 ⇒ 又变回「选不启用 HTTPS、实际强制自签」的假控制；
 *   · 后端少写 deploy-hook ⇒ 90 天后证书静默过期；
 *   · CLI 自己另写一份四步编排（或干脆只打印「请用网页」）⇒ 命令行用户拿不到
 *     同一条链路，两边修 bug 时必然分叉（本守卫 §⑦ 专门钉这个）。
 * 所以路径必须做**相等断言**，接线必须做**存在 + 精确计数**断言。
 *
 * ⚠ 恒绿纪律：先活性自检（每份文件都要命中自己的哨兵），再断言；判据剔注释
 *   并截断 Rust 的 #[cfg(test)] 模块，防止测试里的字符串冒充生产实现。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backendRootOrExit } from './backend-root.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
// 后端仓位置随 CI checkout 布局变化，不写死兄弟目录；探测不到即判红。
const BE = backendRootOrExit('公网访问自动证书守卫')
const read = (base, rel) => readFileSync(join(base, rel), 'utf8')
const fe = (rel) => read(ROOT, rel)

/**
 * 跨仓读取：后端仓文件不存在时给可诊断的失败，不甩 ENOENT 堆栈。
 * 前端仓 CI 检出的是后端仓 main 分支：后端新提交还没 push，这里读到的就是旧树。
 * 判红必须保留（缺文件＝扫描前提不成立，静默跳过会恒绿），但要把发布顺序
 * 直接写进失败原因，否则「先推前端仓」只会看到一段看不懂的 Node 堆栈。
 */
function beOrExit(rel) {
  const p = join(BE, rel)
  if (!existsSync(p)) {
    console.error(`  ✗ 后端仓缺 ${rel}：检出的后端仓版本落后或 PANEL_BACKEND_ROOT 指错（${BE}）`)
    console.error('    前端仓 CI 检出的是后端仓 main 分支；后端新提交尚未 push 时这里仍是旧树。')
    console.error('    请先推送后端仓对应提交，再推送前端仓；已推送则复核 PANEL_BACKEND_ROOT。')
    console.error('FAIL：公网访问自动证书守卫扫描前提不成立（跨仓版本不同步）')
    process.exit(1)
  }
  return readFileSync(p, 'utf8')
}
const be = (rel) => beOrExit(rel)
const errors = []

function stripComments(s) {
  const out = []
  let i = 0
  let state = null
  while (i < s.length) {
    const c = s[i]
    if (state === null) {
      if (s.startsWith('//', i)) { state = 'line'; i += 2; out.push(' '); continue }
      if (s.startsWith('/*', i)) { state = 'block'; i += 2; out.push(' '); continue }
      if (s.startsWith('<!--', i)) { state = 'html'; i += 4; out.push(' '); continue }
      if (c === "'" || c === '"' || c === '`') { state = c; out.push(c); i += 1; continue }
      out.push(c); i += 1
    } else if (state === 'line') {
      if (c === '\n') { state = null; out.push(c) } else out.push(' ')
      i += 1
    } else if (state === 'block' || state === 'html') {
      const end = state === 'block' ? '*/' : '-->'
      if (s.startsWith(end, i)) { state = null; i += end.length; continue }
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

/** Rust 源码：剔注释 + 砍掉 #[cfg(test)] 起的整段（测试字符串不许喂饱判据）。 */
function rustProd(s) { return stripComments(s).split('#[cfg(test)]')[0] }

/** shell 只剔 `#` 开头的整行注释；不剔字符串，脚本里的证书路径是普通赋值。 */
function stripShellComments(s) {
  return s.split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n')
}

function count(s, needle) { return s.split(needle).length - 1 }
function must(s, needle, who) { if (!s.includes(needle)) errors.push(`${who} 缺 ${needle}`) }
function mustNot(s, needle, who, why) {
  if (s.includes(needle)) errors.push(`${who} 不该出现 ${needle}：${why}`)
}
function exactly(s, needle, n, who) {
  const got = count(s, needle)
  if (got !== n) errors.push(`${who}：${needle} 应恰好 ${n} 处，实际 ${got} 处`)
}

// ── 读文件 + 活性自检 ───────────────────────────────────────────────────
const script = stripShellComments(be('deploy/expose-public.sh'))
const paths = rustProd(be('crates/panel-os/src/paths.rs'))
const tls = rustProd(be('crates/panel-os/src/tls.rs'))
const hookTpl = stripShellComments(be('deploy/expose-cert-deploy-hook.sh'))
const api = rustProd(be('crates/panel-api/src/routes/expose.rs'))
const shared = rustProd(be('crates/panel-api/src/expose_acme.rs'))
const cli = rustProd(be('crates/panel-cli/src/cmd/security.rs'))
const cliMain = rustProd(be('crates/panel-cli/src/main.rs')) + '\n' + rustProd(be('crates/panel-cli/src/cli.rs'))
const doc = be('docs/deployment.md')
const view = stripComments(fe('src/views/ExposeWizardView.vue'))
const types = stripComments(fe('src/api/types.ts'))
const feYaml = fe('src/api/openapi.yaml')
const beYaml = be('docs/api/openapi.yaml')

const sentinels = [
  [script, 'NGINX_CONF=', 'expose-public.sh'],
  [paths, 'pub fn expose_cert_dir', 'paths.rs'],
  [tls, 'pub fn acme_http01_args_with_hook', 'tls.rs'],
  [hookTpl, 'TARGET=__TARGET__', 'expose-cert-deploy-hook.sh'],
  [api, 'pub async fn apply(', 'expose.rs'],
  [shared, 'pub async fn run(plan: &Plan, r: &dyn Reporter)', 'expose_acme.rs'],
  [cli, 'pub(crate) fn expose(', 'cmd/security.rs'],
  [cliMain, 'Cmd::Expose {', 'cli.rs'],
  [doc, '### 2.5 公网远程访问', 'docs/deployment.md'],
  [view, 'const tlsMode = ref<TlsMode>', 'ExposeWizardView.vue'],
  [types, 'export interface ExposeApplyReq', 'types.ts'],
  [feYaml, 'ExposeApplyReq:', '前端 openapi.yaml'],
  [beYaml, 'ExposeApplyReq:', '后端 openapi.yaml'],
]
for (const [s, needle, who] of sentinels) {
  if (!s.includes(needle)) errors.push(`哨兵失效：${who} 找不到 ${needle}（扫描前提不成立，不许静默通过）`)
}
if (errors.length) {
  for (const e of errors) console.error(`  ✗ ${e}`)
  console.error('FAIL：公网访问自动证书守卫扫描前提不成立')
  process.exit(1)
}

// ── ① 路径常量必须严格相等（两份事实源不许漂移）──────────────────────
const scriptCert = /^CERT_DIR=(.+)$/m.exec(script)?.[1]?.trim()
const scriptWebroot = /^WEBROOT=(.+)$/m.exec(script)?.[1]?.trim()
const rustCert = /fn expose_cert_dir\(\) -> PathBuf \{\s*PathBuf::from\("([^"]+)"\)/.exec(paths)?.[1]
const rustWebroot = /fn expose_acme_webroot\(\) -> PathBuf \{\s*PathBuf::from\("([^"]+)"\)/.exec(paths)?.[1]
const rustHook = /fn expose_cert_deploy_hook_path\(\) -> PathBuf \{\s*PathBuf::from\("([^"]+)"\)/.exec(paths)?.[1]

if (!scriptCert || !scriptWebroot || !rustCert || !rustWebroot || !rustHook) {
  errors.push('路径常量提取失败（正则没命中，不能当通过）')
} else {
  if (scriptCert !== rustCert) errors.push(`CERT_DIR 漂移：脚本=${scriptCert} / paths=${rustCert}`)
  if (scriptWebroot !== rustWebroot) errors.push(`WEBROOT 漂移：脚本=${scriptWebroot} / paths=${rustWebroot}`)
  if (!rustHook.startsWith('/')) errors.push('deploy-hook 路径必须绝对（certbot renewal 配置长期回调）')
  if (!rustHook.endsWith('expose-cert-deploy-hook.sh')) errors.push('deploy-hook 文件名必须与固定路径约定一致')
}
const marker = /^MARKER=/m.test(script) && /\.self-signed-by-forkpanel/.test(script)
if (!marker) errors.push('脚本缺自签 MARKER 记号')
must(shared, '.self-signed-by-forkpanel', 'expose_acme.rs 的 hook/切换逻辑')
must(shared, 'deploy_hook_source', 'expose_acme.rs')
must(shared, 'include_str!("../../../deploy/expose-cert-deploy-hook.sh")', 'expose_acme.rs（hook 模板编译期内嵌）')
for (const [needle, who] of [
  ['RENEWED_LINEAGE', '读续期产物'],
  ['cp "$RENEWED_LINEAGE/fullchain.pem"', '同步证书链'],
  ['cp "$RENEWED_LINEAGE/privkey.pem"', '同步私钥'],
  ['.self-signed-by-forkpanel', '删自签记号'],
  ['nginx -t', '重载前校验'],
  ['systemctl reload nginx', 'systemd 重载'],
  ['nginx -s reload', '非 systemd 重载'],
  ['__TARGET__', '路径占位符'],
]) {
  must(hookTpl, needle, `expose-cert-deploy-hook.sh（${who}）`)
}

// ── ② certbot argv 必须挂 deploy-hook ─────────────────────────────────
must(tls, '"--deploy-hook", hook', 'tls.rs')
exactly(tls, 'pub fn acme_http01_args_with_hook', 1, 'tls.rs')
must(shared, 'issue_acme_with_hook(', 'expose_acme.rs（共享编排）')

// ── ③ 后端：handler 接线 + 共享四步编排 ───────────────────────────────
for (const [needle, who] of [
  ['pub(crate) fn tls_choice', '五档薄包装'],
  ['crate::expose_acme::choose_tls(', '共享五档判据的调用点'],
  ['cap_keys::SSL_ACME', 'certbot 能力门'],
  ['panel_task::TaskKind::CertIssue', '任务中心提交'],
  ['"mode": "task"', '异步响应'],
  ['mode: "sync"', '同步响应'],
  ['args.push("--no-tls".into())', '无 TLS 真实下发'],
  ['sites::ssl::cert_paths_for(state, &domains)', 'cert_id 路径反查'],
  ['crate::expose_acme::run(&plan, &TaskReporter(progress))', 'Web 任务体委派共享编排'],
  ['impl crate::expose_acme::Reporter for TaskReporter', '任务进度适配'],
]) {
  must(api, needle, `expose.rs（${who}）`)
}
// 编排本体不许在 handler 里重复实现（否则 CLI 与 Web 会分叉）。
mustNot(api, 'issue_acme_with_hook(', 'expose.rs', '四步编排已收敛到 expose_acme.rs')
mustNot(api, 'switch_to_ca_cert(', 'expose.rs', '四步编排已收敛到 expose_acme.rs')

for (const [needle, who] of [
  ['pub fn choose_tls', '五档唯一判据'],
  ['"必须明确选择一种 HTTPS 方式', '拒绝空档'],
  ['"证书链与私钥必须成对提供', '半套证书必须拒'],
  ['pub fn validate_email', '邮箱校验'],
  ['write_deploy_hook(&hook, &cert_dir)', '写续期钩子'],
  ['switch_to_ca_cert(&cert_dir, &cert_pem, &key_pem)', '切换证书'],
  ['反向代理已经装好', '失败中间态说明'],
  ['run_sync_in_blocking(panel_os::Bin::Bash', '经唯一出口调脚本'],
]) {
  must(shared, needle, `expose_acme.rs（${who}）`)
}
exactly(shared, 'pub async fn run(', 1, 'expose_acme.rs 唯一编排入口')
exactly(shared, 'r.set(5,', 1, 'expose_acme.rs 四步')
exactly(shared, 'r.set(30,', 1, 'expose_acme.rs 四步')
exactly(shared, 'r.set(45,', 1, 'expose_acme.rs 四步')
exactly(shared, 'r.set(80,', 1, 'expose_acme.rs 四步')

// ── ④ 脚本：真·无 TLS + challenge 放行 + 不覆盖别人放的证书 + 文案不误导 ──
for (const [needle, who] of [
  ['--no-tls)', '参数解析'],
  ['NO_TLS=1', '变量'],
  ['allow all;', 'no-tls challenge 放行 ACME'],
  ['/.well-known/acme-challenge/', 'HTTP-01 挑战路径'],
  ['已有证书不是本脚本签发的', 'MARKER 复用保护'],
  ['rm -f "$TLS_DROPIN"', 'no-tls 移除 PANEL_TLS'],
  ['sudo panel expose --acme', '命令行自动证书入口'],
  ['只负责反代', '脚本能力边界说明'],
]) {
  must(script, needle, `expose-public.sh（${who}）`)
}
mustNot(script, '本脚本是命令行侧的等价路径', 'expose-public.sh usage',
  '脚本并不做 CA 签发，旧文案会让命令行用户以为跑脚本就等于自动申请证书')

// ── ⑤ 前端：档位、显式下发、异步进度、certbot 缺失可自助修复 ──────────
for (const [needle, who] of [
  ['value="acme"', '自动申请证书单选项'],
  ['value="none"', '不启用单选项'],
  ['placeholder="admin@example.com"', '邮箱输入'],
  ["no_tls: tlsMode.value === 'none'", 'no_tls 显式下发'],
  ["acme: tlsMode.value === 'acme'", 'acme 显式下发'],
  ["cert_id: tlsMode.value === 'custom'", 'cert_id 显式下发'],
  ['startTracking(r.task_id)', '任务进度接线'],
  ['API.events.tasks()', 'SSE 订阅'],
  ['API.tasks.get(id)', '终态轮询兜底'],
  ['API.certs.list()', '证书列表懒加载'],
  ["const scheme = tlsMode.value === 'none' ? 'http' : 'https'", '摘要协议跟档位'],
  ['formDisabled', '任务中防重复提交'],
  ['class="hint warn-hint certbot-hint"', 'certbot 缺失指引必须可见'],
  ['apt install -y certbot', 'Debian/Ubuntu 安装命令'],
  ['dnf install -y certbot', 'RHEL/Fedora 安装命令'],
  ['apk add certbot', 'Alpine 安装命令'],
  ['systemctl restart panel', '装完重启面板服务'],
]) {
  must(view, needle, `ExposeWizardView.vue（${who}）`)
}
exactly(view, 'value="acme"', 1, 'ExposeWizardView.vue')
exactly(view, 'no_tls: tlsMode.value', 1, 'ExposeWizardView.vue')

// ── ⑥ 契约与类型：两份 openapi 逐字节一致 + 新字段齐全 ─────────────────
// 不一致有两种成因，日志里必须能区分，否则会把发布顺序问题误当成源码缺陷：
//   ① 真漂移：改了契约只同步了一边；
//   ② 跨仓版本不同步：前端副本先落地，后端那个提交还没 push，前端 CI 检出的
//      后端 main 仍是旧树。2026-12-25 实盘：前端 37594e5 同步了 MFA enroll 的
//      requestBody（对应后端 bf01503a5），后端尚未 push，前端 CI 只看到旧的
//      ab292c9 ⇒ 本守卫判红，但日志只有一句「不是逐字节一致」，排查时被当成前端源码问题。
// 判据不放松（不一致仍然判红），只是把首个差异位置与补救顺序写进日志。
if (feYaml !== beYaml) {
  const feLines = feYaml.split('\n')
  const beLines = beYaml.split('\n')
  let i = 0
  while (i < Math.max(feLines.length, beLines.length) && feLines[i] === beLines[i]) i += 1
  const clip = (s) => (s === undefined ? '（无此行）' : s.trim().slice(0, 120))
  console.error(`  · 首个差异在第 ${i + 1} 行：`)
  console.error(`      - 后端 ${join(BE, 'docs/api/openapi.yaml')}：${clip(beLines[i])}`)
  console.error(`      + 前端 src/api/openapi.yaml：${clip(feLines[i])}`)
  errors.push('前后端 openapi.yaml 不是逐字节一致'
    + '（若前端副本来自后端尚未 push 的提交：先推后端仓，再重跑本守卫 / 前端 CI）')
}
for (const [needle, who] of [
  ['no_tls:', 'no_tls'],
  ['acme:', 'acme'],
  ['cert_id:', 'cert_id'],
  ['mode:    { type: string, enum: [sync, task]', 'mode 枚举'],
  ['task_id:', 'task_id'],
]) {
  must(feYaml, needle, `openapi.yaml（${who}）`)
  must(beYaml, needle, `openapi.yaml（${who}）`)
}
for (const [needle, who] of [
  ['no_tls?: boolean', 'no_tls'],
  ['acme?: boolean', 'acme'],
  ['cert_id?: number | null', 'cert_id'],
  ["mode?: 'sync' | 'task'", 'mode'],
  ['task_id?: number | null', 'task_id'],
]) {
  must(types, needle, `types.ts（${who}）`)
}

// ── ⑦ CLI：三个新参数 + 共享编排 + certbot 指引 ────────────────────────
for (const [needle, who] of [
  ['acme: bool', '--acme 开关'],
  ['email: Option<String>', '--email 参数'],
  ['no_tls: bool', '--no-tls 开关'],
  ['acme, email, no_tls } =>', 'Cmd::Expose 解构新字段'],
  ['cmd::security::expose(&cli, &os, cmd::security::ExposeOpts {', '委派入口收进具名结构体'],
  ['acme, email, no_tls,\n', 'Cmd::Expose 全字段下发'],
]) {
  must(cliMain, needle, `cli.rs（${who}）`)
}
exactly(cliMain, 'acme: bool', 1, 'cli.rs')
exactly(cliMain, 'no_tls: bool', 1, 'cli.rs')

for (const [needle, who] of [
  ['pub(crate) struct ExposeOpts', '十个入参收进具名结构体'],
  ['pub(crate) fn expose(cli: &Cli, os: &Arc<dyn panel_os::OsAdapter>, opts: ExposeOpts)', '结构体签名'],
  ['expose_acme::choose_tls(expose_acme::TlsFlags {', '五档走共享判据'],
  ['rt.block_on(expose_acme::run(&plan, &CliReporter))', '真正执行共享编排'],
  ['impl expose_acme::Reporter for CliReporter', 'CLI 进度出口'],
  ['panel_os::tls::acme_available()', '跑之前查 certbot'],
  ['TlsChoice::NoTls => args.push("--no-tls".into())', 'no_tls 真实下发'],
  ['apt install -y certbot', 'Debian/Ubuntu 安装命令'],
  ['dnf install -y certbot', 'RHEL/Fedora 安装命令'],
  ['apk add certbot', 'Alpine 安装命令'],
  ['systemctl restart panel', '装完重启面板服务'],
]) {
  must(cli, needle, `cmd/security.rs（${who}）`)
}
mustNot(cli, 'issue_acme_with_hook(', 'cmd/security.rs', 'CLI 不许自己重写 certbot 签发')
mustNot(cli, '--deploy-hook', 'cmd/security.rs', 'CLI 不许自己重写续期钩子')
mustNot(cli, 'if fullchain.is_some() != key.is_some()', 'cmd/security.rs', '不许再留一份独立证书成对判定')
exactly(cli, 'expose_acme::run(', 1, 'cmd/security.rs 共享编排调用点')
exactly(api, 'crate::expose_acme::run(', 1, 'expose.rs 共享编排调用点')

// ── ⑧ 部署文档：certbot 前置条件与两个入口都要写全 ────────────────────
for (const [needle, who] of [
  ['sudo panel expose --acme', '命令行自动证书入口'],
  ['apt install -y certbot', 'Debian/Ubuntu 安装命令'],
  ['dnf install -y certbot', 'RHEL/Fedora 安装命令'],
  ['apk add certbot', 'Alpine 安装命令'],
  ['systemctl restart panel', '装完重启面板服务'],
  ['【公网访问】页', '网页入口'],
]) {
  must(doc, needle, `docs/deployment.md（${who}）`)
}

if (errors.length) {
  for (const e of errors) console.error(`  ✗ ${e}`)
  console.error(`FAIL：公网访问自动申请证书接线守卫 ${errors.length} 项未通过`)
  process.exit(1)
}
console.log('== 公网访问自动申请证书接线守卫 ==')
console.log('  ✓ [1] 脚本 CERT_DIR / WEBROOT 与 panel-os::paths 严格相等，hook 路径固定')
console.log('  ✓ [2] certbot argv 挂 deploy-hook，共享层四步编排与失败中间态齐全')
console.log('  ✓ [3] 脚本真·无 TLS、challenge 放行、不覆盖外部证书，usage 不再误导')
console.log('  ✓ [4] 前端五档显式下发、任务进度、证书列表、certbot 安装指引')
console.log('  ✓ [5] 两份 openapi.yaml 逐字节一致且 types.ts 同步')
console.log('  ✓ [6] CLI 三个新参数接线，与 Web 共用同一份 run()，不另写编排')
console.log('  ✓ [7] 部署文档写全 certbot 安装 / 重启 / 两个入口')
console.log('PASS：一次开启全自动链路完整（Web + CLI）')
