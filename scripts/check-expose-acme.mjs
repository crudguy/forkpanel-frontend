#!/usr/bin/env node
/**
 * 公网访问「一次开启全自动」跨仓接线守卫。
 *
 * 为什么需要：这条链横跨 7 份文件——脚本（nginx/证书路径）、panel-os（路径抽象
 * 与 certbot argv）、panel-api（编排任务）、前端向导（档位/进度）、两份 openapi、
 * types.ts。任一处漂移都不会被 tsc / build / 单测抓到：
 *   · 脚本 CERT_DIR 与 paths::expose_cert_dir() 不一致 ⇒ CA 证书写到 A 处，
 *     nginx 却从 B 处读，签发「成功」但浏览器仍看到自签告警；
 *   · 前端删掉 no_tls 下发 ⇒ 又变回「选不启用 HTTPS、实际强制自签」的假控制；
 *   · 后端少写 deploy-hook ⇒ 90 天后证书静默过期。
 * 所以路径必须做**相等断言**，接线必须做**存在 + 精确计数**断言。
 *
 * ⚠ 恒绿纪律：先活性自检（每份文件都要命中自己的哨兵），再断言；判据剔注释
 *   并截断 Rust 的 #[cfg(test)] 模块，防止测试里的字符串冒充生产实现。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backendRootOrExit } from './backend-root.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
// 后端仓位置随 CI checkout 布局变化，不写死兄弟目录；探测不到即判红。
const BE = backendRootOrExit('公网访问自动证书守卫')
const read = (base, rel) => readFileSync(join(base, rel), 'utf8')
const fe = (rel) => read(ROOT, rel)
const be = (rel) => read(BE, rel)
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

/** shell 只剔 `#` 开头的整行注释；不剔字符串，脚本里的证书路径是普通赋值。 */
function stripShellComments(s) {
  return s.split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n')
}

function count(s, needle) { return s.split(needle).length - 1 }
function must(s, needle, who) { if (!s.includes(needle)) errors.push(`${who} 缺 ${needle}`) }
function exactly(s, needle, n, who) {
  const got = count(s, needle)
  if (got !== n) errors.push(`${who}：${needle} 应恰好 ${n} 处，实际 ${got} 处`)
}

// ── 读文件 + 活性自检 ───────────────────────────────────────────────────
const script = stripShellComments(be('deploy/expose-public.sh'))
const paths = stripComments(be('crates/panel-os/src/paths.rs')).split('#[cfg(test)]')[0]
const tls = stripComments(be('crates/panel-os/src/tls.rs')).split('#[cfg(test)]')[0]
const hookTpl = stripShellComments(be('deploy/expose-cert-deploy-hook.sh'))
const api = stripComments(be('crates/panel-api/src/routes/expose.rs')).split('#[cfg(test)]')[0]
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
must(api, '.self-signed-by-forkpanel', 'expose.rs 的 hook/切换逻辑')
must(api, 'deploy_hook_source', 'expose.rs')
must(api, 'include_str!("../../../../deploy/expose-cert-deploy-hook.sh")', 'expose.rs（hook 模板编译期内嵌）')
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
must(api, 'issue_acme_with_hook(', 'expose.rs')

// ── ③ 后端编排：五档、任务、四步、无 TLS 接线 ─────────────────────────
for (const [needle, who] of [
  ['pub(crate) fn tls_choice', '五档唯一判据'],
  ['"必须明确选择一种 HTTPS 方式', '拒绝空档'],
  ['cap_keys::SSL_ACME', 'certbot 能力门'],
  ['panel_task::TaskKind::CertIssue', '任务中心提交'],
  ['"mode": "task"', '异步响应'],
  ['mode: "sync"', '同步响应'],
  ['args.push("--no-tls".into())', '无 TLS 真实下发'],
  ['sites::ssl::cert_paths_for(state, &domains)', 'cert_id 路径反查'],
  ['write_deploy_hook(&hook, &cert_dir)', '写续期钩子'],
  ['switch_to_ca_cert(&cert_dir, &cert_pem, &key_pem)', '切换证书'],
  ['反向代理已经装好', '失败中间态说明'],
]) {
  must(api, needle, `expose.rs（${who}）`)
}
exactly(api, 'progress.set(5,', 1, 'expose.rs 四步')
exactly(api, 'progress.set(30,', 1, 'expose.rs 四步')
exactly(api, 'progress.set(45,', 1, 'expose.rs 四步')
exactly(api, 'progress.set(80,', 1, 'expose.rs 四步')

// ── ④ 脚本：真·无 TLS + challenge 放行 + 不覆盖别人放的证书 ────────────
for (const [needle, who] of [
  ['--no-tls)', '参数解析'],
  ['NO_TLS=1', '变量'],
  ['allow all;', 'no-tls challenge 放行 ACME'],
  ['/.well-known/acme-challenge/', 'HTTP-01 挑战路径'],
  ['已有证书不是本脚本签发的', 'MARKER 复用保护'],
  ['rm -f "$TLS_DROPIN"', 'no-tls 移除 PANEL_TLS'],
]) {
  must(script, needle, `expose-public.sh（${who}）`)
}

// ── ⑤ 前端：档位、显式下发、异步进度 ──────────────────────────────────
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
]) {
  must(view, needle, `ExposeWizardView.vue（${who}）`)
}
exactly(view, 'value="acme"', 1, 'ExposeWizardView.vue')
exactly(view, 'no_tls: tlsMode.value', 1, 'ExposeWizardView.vue')

// ── ⑥ 契约与类型：两份 openapi 逐字节一致 + 新字段齐全 ─────────────────
if (feYaml !== beYaml) errors.push('前后端 openapi.yaml 不是逐字节一致')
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

if (errors.length) {
  for (const e of errors) console.error(`  ✗ ${e}`)
  console.error(`FAIL：公网访问自动申请证书接线守卫 ${errors.length} 项未通过`)
  process.exit(1)
}
console.log('== 公网访问自动申请证书接线守卫 ==')
console.log('  ✓ [1] 脚本 CERT_DIR / WEBROOT 与 panel-os::paths 严格相等，hook 路径固定')
console.log('  ✓ [2] certbot argv 挂 deploy-hook，后端四步编排与失败中间态齐全')
console.log('  ✓ [3] 脚本真·无 TLS、challenge 放行、不覆盖外部证书')
console.log('  ✓ [4] 前端五档显式下发、任务进度、证书列表、摘要协议一致')
console.log('  ✓ [5] 两份 openapi.yaml 逐字节一致且 types.ts 同步')
console.log('PASS：一次开启全自动链路完整')
