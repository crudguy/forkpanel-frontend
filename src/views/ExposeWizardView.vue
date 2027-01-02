<script setup lang="ts">
/**
 * 公网暴露向导。
 *
 * ## 这一页在解决什么问题
 *
 * 面板默认只监听 `127.0.0.1`（零暴露默认）。要让没摸过命令行的用户开公网，
 * 原来只能让他 SSH 进去跑 `deploy/expose-public.sh -d 域名 [-a 网段]`。这一页把
 * 那次调用搬到网页上——但它**只是壳**：所有 fail-closed 判断（拒 `0.0.0.0/0`、
 * 拒在已裸奔时再装反代、端口探测不可信即拒）仍由脚本自己做，前端不重写、
 * 不"优化"、不替用户放宽。
 *
 * ## 四个刻意的设计
 *
 * 1. **不做表单级校验复制**。域名与 CIDR 的合法性唯一事实源是后端
 *    `panel_core::expose`（与 CLI、与脚本同源）。前端只在「空值就别提交」这种
 *    层面拦一下；复制一份规则必然漂移，而漂移的那份会让人按错误规则提交，
 *    再收到一个看不懂的 400。
 *
 * 2. **能力位 ≠ 已暴露**。`EXPOSE_MANAGE` 只代表「具备开启条件」（有机 nginx +
 *    脚本已装 + 面板跑在 root）。真实状态一律看 `/system/expose/status` 的
 *    `exposed` / `tls`。混用会让人把「能开」读成「已经开了」——在安全页这是
 *    最危险的一类误读。
 *
 * 3. **开启与撤销都要先看后果**。开启 = 把 root 面板挂到公网上（来源白名单选填，
 *    留空即默认放开全部来源），撤销 = 可能让自己正在用的入口失效。两者都走
 *    ConfirmDialog 复述后果，不用 `window.confirm`。
 *
 * 4. **自动申请证书是一整条链，不是跳转指引**。选「自动申请证书」后一次点开启，
 *    后端任务会依次装反代（临时自签）→ 写 certbot 续期钩子 → HTTP-01 签发 →
 *    覆盖 nginx 引用的证书并重载。前端拿 `task_id` 追进度；不再要求用户先去
 *    「网站」建站、再去「证书」申请、最后回来暴露公网。
 */
import { ref, onMounted, onUnmounted, computed, watch } from 'vue'
import { api, errorText, probeUrlReachable } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
// 响应体类型也用 types.ts 里已声明的 `ExposeApplyResp` / `ExposeRemoveResp`：
// 那两个此前一直无人 import，调用点各自写内联字面量类型，于是后端改响应字段时
// 前端不会有任何类型报错——接上才能让契约真正生效。
import { CAP, unsupportedReason, type ExposeStatus, type ExposeApplyReq,
         type ExposeApplyResp, type ExposeRemoveResp, type Cert } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import DirectoryPickerDialog from '@/components/DirectoryPickerDialog.vue'
import RiskBanner from '@/components/RiskBanner.vue'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { toast } from '@/composables/useToast'
import { useEventStream } from '@/composables/useEventStream'

const auth = useAuthStore()

const status = ref<ExposeStatus | null>(null)
/** 已暴露态的域名访问入口；scheme 跟随是否启用 HTTPS 终结。 */
const visitUrl = computed(() => status.value?.domain
  ? `${status.value.tls ? 'https' : 'http'}://${status.value.domain}`
  : '')
const error = ref('')
/** 表单字段级校验错误：就近显示在对应输入框下；error 只留给服务端整段错误。 */
const fieldErrors = ref<Partial<Record<'domain' | 'allow' | 'cert', string>>>({})
const busy = ref(false)

// ── 表单状态 ──
const domain = ref('')
/** 出口 IP / 网段，多行。刻意用 textarea 而非标签输入：用户通常从别处粘一串。 */
const allowText = ref('')

/** TLS 方式：acme=自动申请 CA 可信证书 / none=真·明文 HTTP /
 *  self_signed=现场自签 / custom=已有证书。五档互斥，后端是唯一判定点。 */
type TlsMode = 'acme' | 'none' | 'self_signed' | 'custom'
/** 本页默认必须是可信 HTTPS：安全页把「明文 HTTP」设为首选等于默认不加密。
 *  机器没装 certbot 时回退到自签（仍加密），绝不回退到明文。 */
const canAcme = computed(() => auth.supported(CAP.SSL_ACME))
const tlsMode = ref<TlsMode>(auth.supported(CAP.SSL_ACME) ? 'acme' : 'self_signed')
watch(canAcme, (ok) => { if (!ok && tlsMode.value === 'acme') tlsMode.value = 'self_signed' })
/** 用 X-Forwarded 场景才会用到，默认信任脚本的默认行为 */
const noFirewall = ref(false)
const fullchain = ref('')
const key = ref('')
const pickerOpen = ref(false)
const pickerTarget = ref<'fullchain' | 'key'>('fullchain')
const pickerMode = ref<'file'>('file')
function openFullchainPicker() { pickerTarget.value='fullchain'; pickerOpen.value=true }
function openKeyPicker() { pickerTarget.value='key'; pickerOpen.value=true }
function onPick(p: string) { if (pickerTarget.value==='fullchain') fullchain.value=p; else key.value=p; pickerOpen.value=false }
/** 「用已有证书」可从证书列表选；不选时仍保留手填路径（兼容外部证书）。
 *  列表只在切到 custom 档时懒加载，避免本页无权限读证书时整页报错。 */
const certs = ref<Cert[]>([])
const certId = ref(0)
const certListLoaded = ref(false)
const certListError = ref('')

async function loadCerts() {
  if (certListLoaded.value) return
  certListLoaded.value = true
  certListError.value = ''
  try {
    certs.value = await api.get<Cert[]>(API.certs.list())
  } catch (e) {
    certs.value = []
    certListError.value = errorText(e)
  }
}
watch(tlsMode, (v) => { if (v === 'custom') void loadCerts() })

async function load() {
  error.value = ''
  // 本页是**只读**入口：后端 status 只要求 `system.view`，不要求 `system.manage`
  // （"是否已对外暴露"不是秘密，能看系统概览的人就该看得见）。
  // 故这里**不需要** isUnsupported 分支——501 只由 apply/remove 的
  // ensure_supported 产出，status 从不返回 501；真实失败（403/5xx）一律落到 error。
  busy.value = true
  try {
    status.value = await api.get<ExposeStatus>(API.system.expose.status())
  } catch (e) {
    // 切换过程中面板正重启回回环，旧地址短暂不可达是预期现象，不报成错误横幅。
    if (!switching.value) error.value = errorText(e)
  } finally { busy.value = false }
}

const canManage = computed(() => auth.enabled(CAP.EXPOSE_MANAGE, 'system.manage'))
const capReason = computed(() => unsupportedReason(auth.capabilities, CAP.EXPOSE_MANAGE))

/** 把 textarea 拆成网段数组（去空行、去首尾空格）。 */
function parsedAllow(): string[] {
  return allowText.value.split('\n').map(s => s.trim()).filter(Boolean)
}

/** 脚本输出（成功或失败都可能有，失败时是唯一的信息来源）。 */
const output = ref('')
const outputTitle = ref('')

const confirmApply = ref(false)
const confirmRemove = ref(false)

/** 提交前的后果摘要：让用户在点确认前看清"将把什么挂到公网"。 */
const applySummary = computed(() => {
  const list = parsedAllow()
  const tlsLabel = tlsMode.value === 'acme' ? '自动申请 CA 可信证书'
    : tlsMode.value === 'self_signed' ? '自签证书（浏览器会告警）'
    : tlsMode.value === 'custom' ? '已有证书'
    : '不启用 HTTPS'
  // 协议必须跟着 TLS 选项走：选了「不启用」却仍写 https://，会让用户误以为
  // 传输已加密，而实际是把面板以明文 HTTP 挂到公网。明文档再补显式风险提示。
  const scheme = tlsMode.value === 'none' ? 'http' : 'https'
  const plainRisk = tlsMode.value === 'none'
    ? '⚠ 未启用 HTTPS：账号口令与会话 Cookie 将明文传输，请只在可信网络使用。'
    : ''
  const acmeNote = tlsMode.value === 'acme'
    ? '系统会一次完成反代安装、CA 证书签发与自动续期登记；需先确认域名已解析到本机、公网可访问 80 端口。'
    : ''
  const allowNote = list.length
    ? `只允许来源：${list.join('、')}；名单之外的请求一律拒绝。`
    : '不限制来源（默认放开所有来源）。'
  return `将把面板通过 ${scheme}://${domain.value || '（未填域名）'} 对外提供访问`
    + `（TLS：${tlsLabel}），${allowNote}`
    + `面板始终只监听 127.0.0.1，公网 IP + 端口直连会自动关闭。${plainRisk}${acmeNote}`
    + '若当前正通过公网 IP + 端口访问面板，切换期间本页会断开，完成后将自动跳转到新域名并需要重新登录一次。'
})

function prepareApply() {
  if (!canManage.value || tracking.value) return
  fieldErrors.value = {}
  if (!domain.value.trim()) { fieldErrors.value.domain = '请填写对外域名'; return }
  if (tlsMode.value === 'acme' && !canAcme.value) {
    fieldErrors.value.cert = '当前环境未安装 certbot，无法自动申请证书；请改用自签证书或已有证书'; return
  }
  // 从列表选了证书就不必手填；否则仍要求两个路径成对（后端也会再校验一次）。
  if (tlsMode.value === 'custom' && !certId.value && (!fullchain.value.trim() || !key.value.trim())) {
    fieldErrors.value.cert = '证书链与私钥必须成对填写（或改用自签）'; return
  }
  error.value = ''
  confirmApply.value = true
}

// ── 异步任务进度（自动申请证书走任务中心，可能跑几十秒）────────────────
const taskId = ref<number | null>(null)
const taskState = ref('')
const taskPct = ref(0)
const taskMsg = ref('')
const taskLogs = ref<string[]>([])
const tracking = ref(false)
let pollTimer: ReturnType<typeof setInterval> | undefined

/** 单帧解析：坏帧直接丢弃，不阻断后续事件（与软件页 SSE 同口径）。 */
function parseEv<T>(raw: unknown): T | null {
  if (typeof raw !== 'string') return null
  try { return JSON.parse(raw) as T } catch { return null }
}

// 任务流生命周期（重连计数 / 上限 / 卸载清理）统一在 useEventStream；
// 此前 onerror 是空实现，断网后进度条停在半路而页面毫无提示（审计 P7）。
const taskStream = useEventStream({
  url: () => API.events.tasks(),
  events: {
    progress: (ev) => {
      const d = parseEv<{ id: number; percent: number; message: string | null }>((ev as MessageEvent).data)
      if (!d || d.id !== taskId.value) return
      taskPct.value = d.percent
      if (d.message) taskMsg.value = d.message
    },
    log: (ev) => {
      const d = parseEv<{ id: number; line: string }>((ev as MessageEvent).data)
      if (d && d.id === taskId.value) taskLogs.value.push(d.line)
    },
    finished: (ev) => {
      const d = parseEv<{ id: number; state: string }>((ev as MessageEvent).data)
      if (d && d.id === taskId.value) void finishTracking(d.state)
    },
  },
  // 超限后如实说明「已退回定时查询」：终态仍由 pollTask 兜底，功能不中断。
  onGiveUp: (retries) => {
    taskMsg.value = `任务进度实时推送已断开（连续 ${retries} 次重连失败），已回退为定时查询`
  },
})

function closeTracking() {
  taskStream.close()
  if (pollTimer !== undefined) { clearInterval(pollTimer); pollTimer = undefined }
  tracking.value = false
}
onUnmounted(closeTracking)

function startTracking(id: number) {
  closeTracking()
  taskId.value = id
  taskState.value = 'queued'
  taskPct.value = 0
  taskMsg.value = '任务已提交，等待执行'
  taskLogs.value = []
  tracking.value = true
  taskStream.open()
  pollTimer = setInterval(() => void pollTask(id), 4000)
}

/** SSE 断线 / 丢事件时的终态兜底。 */
async function pollTask(id: number) {
  if (!tracking.value) return
  try {
    const t = await api.get<{ state: string; progress: number }>(API.tasks.get(id))
    if (taskId.value !== id || !tracking.value) return
    taskPct.value = t.progress ?? taskPct.value
    if (t.state !== 'queued' && t.state !== 'running') await finishTracking(t.state)
  } catch {
    // 没有任务查看权限时不每 4 秒刷一次 403：停轮询并给一条可执行的提示。
    if (tracking.value) {
      taskMsg.value = '任务进度暂不可读，请稍后点刷新查看公网访问状态'
      closeTracking()
    }
  }
}

async function finishTracking(state: string) {
  if (!tracking.value) return
  taskState.value = state
  closeTracking()
  if (state === 'ok') {
    outputTitle.value = `已在 ${domain.value.trim()} 开启公网访问（可信证书已生效）`
    output.value = taskLogs.value.join('\n') || '反代、CA 证书签发与自动续期登记均已完成。'
    toast('公网访问已开启，可信证书已生效')
  } else {
    outputTitle.value = '自动申请证书未完成'
    output.value = taskLogs.value.join('\n')
      || `任务状态：${state}。反向代理可能已安装但仍使用临时自签证书，请到任务中心查看失败原因后重试。`
    error.value = ''
  }
  await load()
}

/** 跟踪中的任务没结束前不许再点「开启」，避免同一个副作用跑两遍。 */
const formDisabled = computed(() => busy.value || tracking.value || switching.value || !canManage.value)

// ── 直连模式切换：独立进程收直连 + 装反代，完成后自动跳转新地址 ───────────
// 面板原本绑 0.0.0.0 时，切换必须 systemctl restart panel 回到回环，当前请求会被
// 掐断。后端改用 systemd-run 独立进程执行整条链，本页用 sessionStorage 记住切换
// 目标，探测到新地址就绪后自动跳转（页面刷新 / 断线后也能恢复跟踪）。
const SWITCH_KEY = 'fp_expose_switch'
const SWITCH_MAX_MS = 3 * 60 * 1000
const switching = ref(false)
const switchUrl = ref('')
const switchMsg = ref('')
const switchTimedOut = ref(false)
let switchStartedAt = 0
let switchTimer: ReturnType<typeof setInterval> | undefined

function saveSwitch(url: string, domain: string) {
  try { sessionStorage.setItem(SWITCH_KEY, JSON.stringify({ url, domain, at: Date.now() })) }
  catch { /* 隐私模式下 storage 不可用，仅内存跟踪 */ }
}
function clearSwitchStore() {
  try { sessionStorage.removeItem(SWITCH_KEY) } catch { /* 同上 */ }
}
function stopSwitch() {
  if (switchTimer !== undefined) { clearInterval(switchTimer); switchTimer = undefined }
}
function cancelSwitch() {
  stopSwitch()
  switching.value = false
  switchTimedOut.value = false
  clearSwitchStore()
}
function jumpToSwitch() {
  const url = switchUrl.value
  if (!url) return
  stopSwitch()
  clearSwitchStore()
  window.location.href = url
}
/** 探测新地址是否就绪：no-cors 下只要 nginx/TLS 能应答就 resolve（opaque）；
 *  仍在装反代或签证书时连接/TLS 失败会 reject，继续等直到超时。 */
async function probeSwitch() {
  if (!switching.value) return
  if (await probeUrlReachable(switchUrl.value) && switching.value) {
    switchMsg.value = '新地址已就绪，正在跳转…'
    jumpToSwitch()
    return
  }
  if (switching.value && Date.now() - switchStartedAt >= SWITCH_MAX_MS) {
    stopSwitch()
    switchTimedOut.value = true
    switchMsg.value = '自动跳转等待超时，请点击下方「立即打开新地址」，或查看最近执行日志排查。'
  }
}
function startSwitch(url: string, domain: string) {
  cancelSwitch()
  switchUrl.value = url
  switchStartedAt = Date.now()
  switching.value = true
  switchTimedOut.value = false
  switchMsg.value = `面板正在关闭公网 IP + 端口直连、安装反向代理并配置 HTTPS。当前旧地址会断开，完成后将自动跳转到 ${url} 并需要重新登录一次。`
  saveSwitch(url, domain)
  switchTimer = setInterval(() => void probeSwitch(), 3000)
  void probeSwitch()
}
function restoreSwitch() {
  let raw: string | null = null
  try { raw = sessionStorage.getItem(SWITCH_KEY) } catch { return }
  if (!raw) return
  try {
    const s = JSON.parse(raw) as { url?: string; domain?: string; at?: number }
    if (!s.url || !s.at || Date.now() - s.at > SWITCH_MAX_MS) { clearSwitchStore(); return }
    startSwitch(s.url, s.domain ?? '')
  } catch { clearSwitchStore() }
}
onUnmounted(stopSwitch)

async function doApply() {
  confirmApply.value = false
  busy.value = true; error.value = ''
  // 记下本次提交的域名：响应体缺 `domain` 时用它兜底（见下方 outputTitle）。
  const want = domain.value.trim()
  const body: ExposeApplyReq = {
    domain: want,
    allow: parsedAllow(),
    self_signed: tlsMode.value === 'self_signed',
    fullchain: tlsMode.value === 'custom' && !certId.value ? fullchain.value.trim() : null,
    key: tlsMode.value === 'custom' && !certId.value ? key.value.trim() : null,
    no_firewall: noFirewall.value,
    // 五档显式下发：后端拒绝「一档都不给」，不再让脚本默认值替用户做决定。
    no_tls: tlsMode.value === 'none',
    acme: tlsMode.value === 'acme',
    cert_id: tlsMode.value === 'custom' && certId.value ? certId.value : null,
  }
  try {
    const r = await api.post<ExposeApplyResp>(API.system.expose.apply(), body)
    if (r.mode === 'switch') {
      // 直连模式：后端已拉起独立进程切换监听，当前旧地址会断开。
      // 展示明确进度并探测新地址，就绪后自动跳转（不再让用户去命令行）。
      const url = r.redirect_url || `${tlsMode.value === 'none' ? 'http' : 'https'}://${r.domain ?? want}`
      outputTitle.value = `正在切换为域名访问（${r.domain ?? want}）`
      output.value = r.output ?? ''
      startSwitch(url, r.domain ?? want)
      return
    }
    if (r.task_id) {
      // 异步档：不 toast 成功、不 load 状态，等任务终态再说（否则就是假成功）。
      outputTitle.value = '正在开启公网访问并申请证书'
      output.value = ''
      startTracking(r.task_id)
      return
    }
    // 兜底：响应体缺 `domain`（字段改名 / 降级响应）时回落到用户填的值，
    // 否则标题会渲染成「已在 undefined 开启公网访问」。
    // 与紧邻的 `r.output ?? ''` 同口径——同一函数内不该一处兜一处不兜。
    outputTitle.value = `已在 ${r.domain ?? want} 开启公网访问`
    output.value = r.output ?? ''
    toast('已关闭公网 IP 直连，改用域名访问')
    await load()
  } catch (e) {
    // 连接中断 ≠ 开启失败，也 ≠ 一定在切换：如实说明并给出可核查的入口，
    // 不替用户下结论（此前把任何 network 错误都写成「正在切换」是有歧义的）。
    const msg = errorText(e)
    const interrupted = /failed to fetch|network|load failed|连接|超时/i.test(msg)
    const url = `${tlsMode.value === 'none' ? 'http' : 'https'}://${want}`
    outputTitle.value = interrupted ? '连接中断，请确认切换结果' : '开启失败'
    output.value = interrupted
      ? `请求在面板切换监听方式时被中断，无法据此判断 ${want} 是否已生效。\n`
        + `请稍后刷新本页查看状态与「最近执行日志」；若 ${url} 已可打开，请直接用它登录并重新确认公网访问状态。\n`
        + `原始连接提示：${msg}`
      : msg
    error.value = ''
  } finally { busy.value = false }
}

async function doRemove() {
  confirmRemove.value = false
  busy.value = true; error.value = ''
  try {
    const r = await api.post<ExposeRemoveResp>(API.system.expose.remove())
    outputTitle.value = '已撤销公网访问'
    output.value = r.output ?? ''
    toast('已撤销公网访问')
    await load()
  } catch (e) {
    // 与 doApply 的失败分支**完全同口径**：写进 output（可见）并清掉 error。
    // 否则撤销失败时同一段原因会同时出现在顶部横幅与 <pre> 里。
    outputTitle.value = '撤销失败'
    output.value = errorText(e)
    error.value = ''
  } finally { busy.value = false }
}

onMounted(() => { restoreSwitch(); void load() })
</script>

<template>
  <div class="expose-view">
    <EmptyState v-if="!auth.supported(CAP.EXPOSE_MANAGE) && !status?.supported"
      title="当前环境不支持公网暴露向导"
      hint="此功能需要相应的 Web 服务器、脚本和 root 权限。在此之前可用 SSH 端口转发访问：ssh -L <面板端口>:127.0.0.1:<面板端口> <user>@<server>，再打开 http://127.0.0.1:<面板端口>。面板端口即你当前访问本面板所用地址中的端口。"
      :reason="capReason ?? status?.unsupported_reason ?? undefined" />
    <!-- ⚠️ 整页置灰由 `capabilitySync.test.ts` 钉住（后端 apply/remove 双侧已接
         ensure_supported），故此处**不**降级成"进了页面再说"——但必须给出替代
         通道，否则用户看到灰项无从下手，观感等同于功能缺失。
         判据多加一道 `&& !status?.supported`：能力位**尚未加载完**时
         `auth.supported` 会因 capabilities 为空而误判为"不支持"，此时若后端
         status 已明确 supported，就放行进页面（契约里 redundant 下发的
         `ExposeStatus.supported` / `unsupported_reason` 在此被真正消费）。
         该兜底不新增 EXPOSE_MANAGE 能力位判据的出现次数，门控仍由能力位主导。 -->

    <template v-else>
      <div class="tools-row">
        <div class="status-line">
          <!-- ⚠️ `status` 为空时**不得给出任何结论**。此前徽章无条件渲染，
               `status?.exposed` 为 undefined 时落到绿色「仅本机可访问」——
               把「首帧加载中 / 读取失败」呈现成了「确定未暴露」。在安全页上，
               「以为没暴露」与「以为已暴露」是同样危险的一类误读。 -->
          <template v-if="status">
            <span class="badge" :class="status.exposed ? 'badge-warn' : 'badge-ok'">
              {{ status.exposed ? '正在对外暴露' : '仅本机可访问' }}
            </span>
            <span v-if="status.exposed" class="badge" :class="status.tls ? 'badge-ok' : 'badge-danger'">
              {{ status.tls ? 'HTTPS 已启用' : '无 HTTPS' }}
            </span>
            <span v-if="!status.script_installed" class="badge badge-danger">脚本缺失</span>
          </template>
          <span v-else class="badge badge-danger">状态未知（读取失败，请点刷新重试）</span>
        </div>
        <span class="spacer" />
        <RefreshBtn :disabled="busy" @click="load" />
      </div>

      <p v-if="error" class="err" role="alert">{{ error }}</p>

      <RiskBanner v-if="status && !status.script_installed" level="danger"
        title="expose-public.sh 未安装"
        text="没有这个脚本就无法改 nginx 与防火墙，向导的开关会失败。重跑 install.sh 或手动把 deploy/expose-public.sh 装到 /usr/local/share/forkpanel/ 后刷新本页。" />

      <!-- 已暴露态：先给"怎么访问 / 怎么撤"，表单收起来避免误改 -->
      <section v-if="status?.exposed" class="card">
        <div class="sec-head"><Icon name="globe" :size="16" /> 公网访问已开启
          <HintTip wide label="公网访问已开启说明">
            <p>面板只监听本机回环，由反向代理对外提供访问；<b>公网 IP + 端口直连已自动关闭</b>。<b>撤销</b>后会退回仅本机访问，SSH 隧道照常可用。</p>
          </HintTip>
        </div>
        <div v-if="visitUrl" class="visit-box">
          <span>访问地址：<a class="visit-link" :href="visitUrl" target="_blank" rel="noopener">{{ visitUrl }}</a></span>
          <span class="hint">已关闭公网 IP + 端口直连，请改用此域名访问。</span>
        </div>
        <RiskBanner level="warn" title="撤销前请确认你还有别的入口"
          text="撤销会移除本页写入的配置。如果你此刻正是通过这个公网域名操作面板，撤销后当前页面会失效，请先准备好 SSH 隧道或本机访问。" />
        <div class="row">
          <button class="btn-ghost danger" :disabled="formDisabled"
            :title="canManage ? '' : '无 system.manage 权限'"
            @click="confirmRemove = true">撤销公网访问</button>
        </div>
      </section>

      <!-- 未暴露态：向导表单 -->
      <section v-else-if="status" class="card">
        <div class="sec-head"><Icon name="network" :size="16" /> 开启公网访问
          <HintTip wide label="开启公网访问说明">
            <p>面板默认只监听 <code>127.0.0.1</code>。开启后由反向代理对外提供访问，面板自身不直接暴露。来源网段选填：留空默认放开所有来源，填写后只允许名单内来源。</p>
          </HintTip>
        </div>

        <div class="form">
          <label class="field" :class="{ 'has-err': !!fieldErrors.domain }">
            <span class="lbl">对外域名 <em>必填</em><HintTip
              text="至少两级，且顶级域不能是数字（防止把 IP 填进来）。需已解析到本机。"
              label="对外域名说明" /></span>
            <input v-model="domain" placeholder="panel.example.com" autocomplete="off" />
            <span v-if="fieldErrors.domain" class="field-err" role="alert">{{ fieldErrors.domain }}</span>
          </label>

          <label class="field" :class="{ 'has-err': !!fieldErrors.allow }">
            <span class="lbl">允许访问的来源网段 <em>选填</em><HintTip wide label="允许访问的来源网段说明">
              <p>一行一个，填 IP 或网段。<b>留空 = 不限制来源（默认放开所有来源）</b>；填了则只允许名单内来源、<b>名单之外的请求一律拒绝</b>。填 <code>0.0.0.0/0</code>（放行所有）会被拒绝——要放开全部来源直接留空即可。</p>
            </HintTip></span>
            <textarea v-model="allowText" rows="3"
              placeholder="留空 = 不限制来源&#10;203.0.113.10&#10;198.51.100.0/24" />
            <span v-if="fieldErrors.allow" class="field-err" role="alert">{{ fieldErrors.allow }}</span>
          </label>

          <div class="field">
            <span class="lbl">HTTPS<HintTip wide label="HTTPS 方式说明">
              <p><b>自动申请证书</b>一次完成反代安装、CA 证书签发与续期登记，不必先建站点再到证书页申请。</p>
              <p>自签证书浏览器会告警；「不启用」是真·明文 HTTP，仅限可信网络。</p>
            </HintTip></span>
            <div class="radios">
              <label class="radio"><input v-model="tlsMode" type="radio" value="acme" :disabled="!canAcme" /> 自动申请证书（推荐）</label>
              <label class="radio"><input v-model="tlsMode" type="radio" value="none" /> 不启用</label>
              <label class="radio"><input v-model="tlsMode" type="radio" value="self_signed" /> 自签证书</label>
              <label class="radio"><input v-model="tlsMode" type="radio" value="custom" /> 用已有证书</label>
            </div>
            <!-- certbot 缺失是**阻断态**，不是可收起的说明：必须直接给出可复制的
                 安装命令与「重启面板服务」，否则用户只看到一句「不可用」无处下手。 -->
            <div v-if="!canAcme" class="hint warn-hint certbot-hint">
              当前环境未安装 certbot，自动申请证书不可用。安装后重启面板服务：
              <code>sudo apt install -y certbot &amp;&amp; sudo systemctl restart panel</code>
              <span>（RHEL/Fedora：dnf install -y certbot；Alpine：apk add certbot；也可在【服务 / 软件包】页安装。）</span>
            </div>
            <span v-else-if="tlsMode === 'self_signed'" class="hint warn-hint">
              自签证书没有可信第三方背书，浏览器会显示"非私密连接"。仅适合临时或内网自用。
            </span>
          </div>

          <template v-if="tlsMode === 'custom'">
            <div class="cert-row">
              <label class="field">
                <span class="lbl">从证书列表选择<HintTip
                  text="选中后由面板按证书记录定位证书链与私钥；列表读不到或证书在别处时，仍可右侧手填路径。"
                  label="从证书列表选择说明" /></span>
                <select v-model.number="certId">
                  <option :value="0">不选择（手填路径）</option>
                  <option v-for="c in certs" :key="c.id" :value="c.id">{{ c.domain }} · {{ c.issuer || '未知签发者' }}</option>
                </select>
                <span v-if="certListError" class="hint warn-hint">证书列表读取失败，可继续手填路径。</span>
              </label>
              <label class="field" :class="{ 'has-err': !!fieldErrors.cert }">
                <span class="lbl">证书链路径 <em>与私钥成对</em></span>
                <div class="input-row"><input v-model="fullchain" placeholder="/etc/ssl/certs/panel.fullchain.pem" class="mono" /><button type="button" class="btn-ghost btn-sm" @click="openFullchainPicker">浏览</button></div>
              </label>
              <label class="field" :class="{ 'has-err': !!fieldErrors.cert }">
                <span class="lbl">私钥路径<HintTip
                  text="证书链与私钥两个都给才算数；只给一个后端会拒绝（避免静默回退成自签）。"
                  label="私钥路径说明" /></span>
                <div class="input-row"><input v-model="key" placeholder="/etc/ssl/private/panel.key" class="mono" /><button type="button" class="btn-ghost btn-sm" @click="openKeyPicker">浏览</button></div>
                <span v-if="fieldErrors.cert" class="field-err" role="alert">{{ fieldErrors.cert }}</span>
              </label>
            </div>
          </template>

          <DirectoryPickerDialog :open="pickerOpen" mode="file" :initial-path="fullchain || '/'"
            @select="onPick" @cancel="pickerOpen = false" />

          <label class="check">
            <input v-model="noFirewall" type="checkbox" />
            不自动放行防火墙端口<HintTip
              text="勾选后由你自己放行 80/443；面板不碰防火墙规则。"
              label="不自动放行防火墙端口说明" />
          </label>
        </div>

        <div class="row">
          <button class="btn-primary" :disabled="formDisabled"
            :title="canManage ? '' : '无 system.manage 权限'"
            @click="prepareApply">开启公网访问</button>
        </div>
      </section>

      <p v-else-if="busy" class="tip">读取状态中…</p>

      <!-- 直连模式切换：独立进程在后台收直连 + 装反代，完成后自动跳转新地址 -->
      <section v-if="switching" class="card">
        <div class="sec-head"><Icon name="globe" :size="16" /> 正在切换为域名访问</div>
        <p class="tip">{{ switchMsg }}</p>
        <div class="visit-box">
          <span>新地址：<a class="visit-link" :href="switchUrl" target="_blank" rel="noopener">{{ switchUrl }}</a></span>
        </div>
        <div class="row">
          <button class="btn-primary btn-sm" @click="jumpToSwitch">立即打开新地址</button>
          <button v-if="!switchTimedOut" class="btn-ghost btn-sm" @click="cancelSwitch">取消自动跟踪</button>
        </div>
      </section>

      <!-- 异步任务进度：自动申请证书可能跑几十秒，不能让页面看起来「点了没反应」 -->
      <section v-if="taskId" class="card">
        <div class="sec-head"><Icon name="file" :size="16" /> 任务进度</div>
        <div class="progress-line">
          <span class="badge" :class="taskState === 'ok' ? 'badge-ok' : taskState === 'failed' ? 'badge-danger' : 'badge-warn'">
            {{ taskMsg || taskState }}
          </span>
          <span class="spacer" />
          <span class="pct">{{ taskPct }}%</span>
        </div>
        <div class="progress-track"><div class="progress-fill" :style="{ width: taskPct + '%' }" /></div>
        <pre v-if="taskLogs.length" class="output">{{ taskLogs.join('\n') }}</pre>
      </section>

      <!-- 脚本输出：成功给个"它做了什么"的交代，失败给唯一的排查线索 -->
      <section v-if="output" class="card">
        <div class="sec-head"><Icon name="file" :size="16" /> {{ outputTitle }}</div>
        <pre class="output">{{ output }}</pre>
        <button class="btn-ghost btn-sm" @click="output = ''">收起</button>
      </section>

      <!-- 最近执行日志：落盘在服务器，刷新页面 / 任务中断后仍可查（含 ACME 失败原因） -->
      <section v-if="status?.last_log" class="card">
        <div class="sec-head"><Icon name="file" :size="16" /> 最近执行日志</div>
        <pre class="output">{{ status.last_log }}</pre>
      </section>
    </template>

    <ConfirmDialog :open="confirmApply" danger title="确认开启公网访问"
      :detail="applySummary"
      @confirm="doApply" @cancel="confirmApply = false" />

    <ConfirmDialog :open="confirmRemove" danger title="确认撤销公网访问"
      detail="将移除本向导写入的 nginx 反代配置与 systemd drop-in，面板退回只监听 127.0.0.1。若你正通过公网域名访问面板，撤销后本页会立即失效。"
      @confirm="doRemove" @cancel="confirmRemove = false" />
  </div>
</template>

<style scoped>
.input-row { display: flex; gap: 6px; }
.input-row input { flex: 1; min-width: 0; }
/* 「用已有证书」三录入框（列表选择 / 证书链 / 私钥）一行并排；窄屏自动折行 */
.cert-row { display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-start; }
.cert-row > .field { flex: 1 1 220px; min-width: 0; }
.expose-view { display: flex; flex-direction: column; gap: 4px; }
.status-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.visit-box {
  display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; margin-bottom: 12px;
  background: var(--c-surface-2); border: 1px solid var(--c-border);
  border-radius: var(--radius-xs); font-size: var(--fs-13);
}
.visit-link { color: var(--c-primary); font-family: var(--mono); word-break: break-all; }

.form { display: flex; flex-direction: column; gap: 14px; margin: 4px 0 14px; }
.field { display: flex; flex-direction: column; gap: 5px; }
.lbl { font-size: var(--fs-13); color: var(--c-text); font-weight: 600; }
.lbl em { font-style: normal; font-weight: 400; font-size: var(--fs-12); color: var(--c-text-dim); margin-left: 6px; }
.hint { font-size: var(--fs-12); color: var(--c-text-dim); line-height: 1.6; }
.warn-hint { color: var(--c-warn); }
.certbot-hint { display: flex; flex-direction: column; gap: 4px; }
.certbot-hint code { font-family: var(--mono); font-size: var(--fs-12); word-break: break-all; }
textarea { font-family: var(--mono); resize: vertical; }
.radios { display: flex; gap: 16px; flex-wrap: wrap; }
.radio { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-13); cursor: pointer; }
.check { display: flex; align-items: center; gap: 8px; font-size: var(--fs-13); cursor: pointer; flex-wrap: wrap; }
.check .hint { margin-left: 2px; }

.output {
  margin: 0 0 10px; padding: 12px; max-height: 340px; overflow: auto;
  background: var(--c-surface-2); border: 1px solid var(--c-border); border-radius: var(--radius-xs);
  font-family: var(--mono); font-size: var(--fs-12); line-height: 1.6;
  color: var(--c-text); white-space: pre-wrap; word-break: break-word;
}
.progress-line { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.pct { font-family: var(--mono); font-size: var(--fs-12); color: var(--c-text-dim); }
.progress-track { height: 6px; border-radius: 999px; background: var(--c-surface-2); overflow: hidden; }
.progress-fill { height: 100%; background: var(--c-primary); transition: width .3s ease; }
</style>
