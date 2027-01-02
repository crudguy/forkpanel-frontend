<script setup lang="ts">
/**
 * 防火墙（白名单模型）。
 *
 * 三个刻意的安全设计：
 * 1. 端口只有「显式放行」与「未放行（即禁用）」两态：表单只提交 allow，
 *    禁用端口 = 删除对应的放行记录，不再堆 deny/reject 规则。
 * 2. 当前生效 SSH 端口的放行不能在本页删除（会当场失联）：按钮直接置灰，
 *    指引去【安全】页改端口——改端口会自动放行新端口并删除旧放行。
 * 3. 后端在写规则前无条件快照并在失败时回滚，UI 明确告知这一点。
 */
import { ref, onMounted, computed, nextTick, watch } from 'vue'
import { api, errorText, isUnsupported } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { CAP, fwActionLabel, fwBackendLabel, fwProtocolLabel } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import HintTip from '@/components/HintTip.vue'
import Icon from '@/components/Icon.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import SortTh from '@/components/SortTh.vue'
import TablePager from '@/components/TablePager.vue'
import { useTableControls, type SortColumn } from '@/composables/useTableControls'
import { toast } from '@/composables/useToast'
import { matchFields } from '@/composables/listSearch'
import { parsePorts, applyConfirm, applyToast, portExposure, portExposureLabel, SSH_DISABLE_HINT } from '@/composables/firewallRules'

interface Rule {
  id: string; ports: string; protocol: string; action: string
  direction: string; source: string | null; comment: string | null; panel_managed: boolean
}

const auth = useAuthStore()
const rules = ref<Rule[]>([])

// ── 规则表：分页 + 排序（全站表格约定，共享 useTableControls / SortTh / TablePager）──
/** 端口是字符串，且可能是 "80" / "80,443" / "8000-8100"：取首个数字按数值比较
 *  （`Number("80,443")` 是 NaN，直接相减会让整列顺序失效）；解析不出数字的排最后。 */
function portNum(s: string): number {
  const m = /^\d+/.exec((s ?? '').trim())
  return m ? Number(m[0]) : Infinity
}
const ruleSortCols: SortColumn<Rule>[] = [
  { key: 'ports', dir: 'asc', compare: (a, b) => { const x = portNum(a.ports), y = portNum(b.ports); return x === y ? 0 : x - y } },
  { key: 'protocol', dir: 'asc', compare: (a, b) => (a.protocol ?? '').localeCompare(b.protocol ?? '') },
  { key: 'action', dir: 'asc', compare: (a, b) => (a.action ?? '').localeCompare(b.action ?? '') },
  { key: 'direction', dir: 'asc', compare: (a, b) => (a.direction ?? '').localeCompare(b.direction ?? '') },
  { key: 'source', dir: 'asc', compare: (a, b) => (a.source ?? '').localeCompare(b.source ?? '') },
  { key: 'comment', dir: 'asc', compare: (a, b) => (a.comment ?? '').localeCompare(b.comment ?? '') },
  { key: 'panel_managed', dir: 'asc', compare: (a, b) => Number(a.panel_managed) - Number(b.panel_managed) },
]
// 默认按端口升序：这张表的常见用途是查「某端口放没放行」，升序让同端口族（22/80/443、
// 8000-8100）彼此相邻；同时给出稳定顺序，不必依赖后端每次返回的排列。
// 规则表本地检索：端口 / 来源 / 备注 / 协议都是肉眼定位规则时用的字段。
// 协议存的是枚举值，故同时匹配 label（用户会搜「tcp」「TCP」，也会搜中文显示名）。
const q = ref('')
const filteredRules = computed(() => rules.value.filter(r => matchFields(q.value, [
  r.ports, r.source, r.comment, r.protocol, fwProtocolLabel(r.protocol),
])))
const { size, page, pageCount, pageRows, total, sortDir, toggleSort, changeSize, gotoPage, isSorted } =
  useTableControls<Rule>({
    rows: filteredRules, defaultSize: 20, defaultSort: { key: 'ports', dir: 'asc' }, columns: ruleSortCols,
    persistKey: 'firewall.rules',
  })
/** 改搜索词回第一页 */
watch(q, () => { page.value = 1 })

const backend = ref('')
const active = ref(false)
const error = ref('')
/** 警告通道：后端 warnings（部分生效/部分忽略）不是失败，不当错误渲染 */
const warn = ref('')
const busy = ref(false)
/** 空态「放行端口」CTA：滚动到放行表单 */
const allowCard = ref<HTMLElement | null>(null)
function focusAllow() {
  nextTick(() => allowCard.value?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
}
const ports = ref('')
/** 只读观察值：面板链的默认策略 + 本机监听端口，解释「为什么列表里没有 22」 */
const defaultPolicy = ref<string | null>(null)
/** 归纳默认策略三态：放行 / 拒绝 / 读不到。nft 报 accept，ufw 报 deny（也可能 drop/reject），
 *  两处展示与文案必须共用此判据，否则 ufw 的 deny 会落进「读不到」分支、文案说反。 */
type PolicyKind = 'accept' | 'deny' | 'unknown'
function policyKind(p: string | null): PolicyKind {
  if (p === 'accept') return 'accept'
  if (p === 'deny' || p === 'drop' || p === 'reject') return 'deny'
  return 'unknown'
}
const listeningPorts = ref<number[]>([])
/** 后端现读下发的当前生效 SSH 端口：删它的 allow 会当场失联，前端必须提前拦住。 */
const effectiveSshPort = ref(22)
/** SSH 受保护端口集（生效端口 + 过渡期/历史配置端口）：用于识别旧 SSH 端口。 */
const protectedPorts = ref<number[]>([])
const source = ref('')
const comment = ref('')

async function load() {
  error.value = ''
  // 请求级门控：能力位为 no 时后端返 501。template 里的 EmptyState 只挡渲染，
  // 不挡请求——不 gate 的话用户先看到红色报错再看到"不支持"，体验割裂。
  if (!auth.supported(CAP.FIREWALL_MANAGE)) return
  try {
    const r = await api.get<{ backend: string; active: boolean; rules: Rule[]; protected_ports?: number[]; effective_ssh_port?: number | null; default_policy?: string | null; listening_ports?: number[] }>(API.firewall.rules())
    backend.value = r.backend; active.value = r.active
    // 兜底：后端无规则时可能返 null（表格的 sorted/统计都假定是数组）
    rules.value = r.rules ?? []
    // 旧后端没有这两个字段时保持 null/[]，UI 如实显示「读不到」，不猜放行/封禁
    defaultPolicy.value = r.default_policy ?? null
    listeningPorts.value = r.listening_ports ?? []
    effectiveSshPort.value = r.effective_ssh_port ?? 22
    protectedPorts.value = r.protected_ports ?? []
    loaded.value = true
  } catch (e) { loaded.value = false; error.value = errorText(e) }
}

/** 本机监听端口 + 由显式规则与默认策略推断的状态（只读观察值，不是可删规则）。
 *
 * 旧 SSH 端口（改端口后已切走、但系统仍监听）在默认拒绝下只是残留监听，
 * 既不是暴露面也不是可删规则；列出来会变成「改一次端口多一条默认拒绝记录」。
 * 因此这类芯片不展示——仅限「非当前生效端口的受保护 SSH 端口 + 默认拒绝」，
 * 其它端口（含被显式放行的保留旧端口）照旧如实展示。 */
const listeningRows = computed(() => [...listeningPorts.value]
  .sort((a, b) => a - b)
  .map(port => ({
    port,
    // 已读到状态且确认未启用时传 false（区别于读取失败/未知），芯片才能如实说「未启用防火墙」
    exposure: portExposure(port, rules.value, defaultPolicy.value, loaded.value ? active.value : null),
  }))
  .filter(row => !(row.exposure === 'default-deny'
    && row.port !== effectiveSshPort.value
    && protectedPorts.value.includes(row.port))))

const canManage = computed(() => auth.enabled(CAP.FIREWALL_MANAGE, 'firewall.manage'))
/** fail2ban 按钮的门控：后端只要求 firewall.manage 权限 + FAIL2BAN 能力（后者由区块 v-if 保证） */
const canF2b = computed(() => auth.can('firewall.manage'))
/** 是否成功读到过真实状态：失败时不能把「未知」渲染成「未启用」（会诱导用户去点启用） */
const loaded = ref(false)

async function apply() {
  busy.value = true; error.value = ''; confirmAllow.value = false; fieldErrs.value = {}
  // 白名单模型：表单只提交放行；禁用走删除放行记录。
  const applied = ports.value
  try {
    const r = await api.post<{ added: number; removed: number; unchanged: number; warnings: string[] }>(
      API.firewall.rules(),
      { rules: [{ ports: applied, protocol: 'tcp', action: 'allow',
                  source: source.value || undefined, comment: comment.value || undefined }] })
    warn.value = r.warnings?.length ? r.warnings.join('；') : ''
    ports.value = ''; source.value = ''; comment.value = ''
    // 后端幂等：同一规则重复提交计 unchanged、added 为 0。不区分的话用户会以为"又加了一条"。
    toast(applyToast('allow', applied, r.added))
    // await：重载完成前 busy 保持 true，否则这段窗口里用户能再点一次
    await load()
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}

// P1：放行端口校验 + 提交前确认（注释设计点 2 的落地）
const confirmAllow = ref(false)
const allowSummary = ref('')
const allowTitle = ref('确认放行端口')
const allowDanger = ref(false)
const allowErr = ref('')
/** 字段级校验错误：就近挂在出问题的那个输入框下方。
 *  校验规则与文案原样不动，只改落点；allowErr 只留归属不到具体输入框的错误。 */
const fieldErrs = ref<Partial<Record<'ports' | 'source', string>>>({})
function clearFieldErr(k: 'ports' | 'source') {
  if (fieldErrs.value[k]) delete fieldErrs.value[k]
}
function validSource(s: string): boolean {
  const raw = s.trim()
  if (!raw) return true
  // 拆可选前缀长度（纯数字、拒绝前导零），与后端 parse_cidr 的 IPv4/IPv6 口径保持一致
  let ip = raw
  let prefix: string | undefined
  const slash = raw.lastIndexOf('/')
  if (slash !== -1) {
    ip = raw.slice(0, slash)
    prefix = raw.slice(slash + 1)
    if (!/^(0|[1-9]\d*)$/.test(prefix)) return false
  }
  if (!ip) return false
  if (ip.includes(':')) {
    // IPv6：由 WHATWG URL 严格校验语法（支持 :: 压缩与内嵌 IPv4）；
    // 显式拒绝 zone id（%eth0）等后端 IpAddr 不接受的形式。
    if (ip.includes('%')) return false
    try { new URL(`http://[${ip}]/`) } catch { return false }
    return prefix === undefined || Number(prefix) <= 128
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!m) return false
  // IPv4 每段 0-255，并拒绝前导零（01 这类写法在部分后端语义不同）
  const octets = [m[1], m[2], m[3], m[4]]
  if (octets.some(o => (o.length > 1 && o.startsWith('0')) || Number(o) > 255)) return false
  return prefix === undefined || Number(prefix) <= 32
}
function prepareApply() {
  allowErr.value = ''
  fieldErrs.value = {}
  if (!canManage.value) return
  if (!active.value) { allowErr.value = '防火墙未启用：请先启用，再添加放行规则'; return }
  const p = parsePorts(ports.value, 'allow')
  if (!p.ok) { fieldErrs.value = { ports: p.msg! }; return }
  if (!validSource(source.value)) { fieldErrs.value = { source: '来源格式无效（应为 IPv4/IPv6 或 CIDR，如 1.2.3.4、10.0.0.0/8、2001:db8::/32）' }; return }
  const c = applyConfirm('allow', ports.value, source.value, false)
  allowTitle.value = c.title
  allowSummary.value = c.detail
  allowDanger.value = c.danger
  confirmAllow.value = true
}

/** 待确认的关闭动作（审计 U5：window.confirm → ConfirmDialog）。 */
const confirmOff = ref(false)
/** 待确认的启用动作：默认拒绝会把未放行的监听端口立即切断，必须先说清。 */
const confirmOn = ref(false)

// 原实现把「关闭」与「启用」压在一个 toggleActive 里：关闭分支置 confirmOff 后
// 直接 return，而确认框回调又指回同一函数 → active 仍为 true，永远走不到发请求的
// 分支（且模板里根本没有 confirmOff 对应的确认框，点了完全没反应）；
// 同时「启用」分支的 body 写死 enabled:false，点启用实际是下发关闭。
// 现拆成：按钮只决定「要不要先确认」，实际下发统一走 setActive(on)。
function toggleActive() {
  // 状态未知时 active 是首屏默认 false，照旧切换会把「读失败」当成「未启用」，
  // 一次点击可能反向关掉正在运行的防火墙。按钮已禁用，这里再兜一道程序化触发。
  if (!loaded.value) return
  if (active.value) { confirmOff.value = true; return }
  confirmOn.value = true
}

async function setActive(on: boolean) {
  // 确认框回调也会走这里：等待确认期间若状态读取失败，同样不许下发。
  if (!loaded.value) return
  busy.value = true
  try {
    await api.put(API.firewall.setEnabled(), { enabled: on })
    toast(on ? '已启用防火墙' : '已关闭防火墙')
    // await：重载完成前 busy 保持 true，避免这段窗口里重复切换
    await load()
  }
  catch (e) { error.value = errorText(e) }
  finally { busy.value = false; confirmOff.value = false; confirmOn.value = false }
}

// ── 删除规则 ──
// 只允许删面板自己创建的（后端同样会拒绝用户自建规则，这里是双保险）：
// 删掉用户手动加的防火墙规则，等于替用户拆掉他自己的安全措施。
const delTarget = ref<Rule | null>(null)
/** 这条 allow 是否覆盖当前生效 SSH 端口：是则不能从本页删，必须先去安全页迁移。 */
function isCurrentSshAllow(r: Rule): boolean {
  if (r.action !== 'allow' || r.direction !== 'in') return false
  const p = parsePorts(r.ports, 'allow')
  if (!p.ok) return false
  return p.all || p.singles.includes(effectiveSshPort.value)
    || p.ranges.some(([a, b]) => effectiveSshPort.value >= a && effectiveSshPort.value <= b)
}
function askDelete(r: Rule) {
  if (r.panel_managed && !isCurrentSshAllow(r)) delTarget.value = r
}
function ruleLabel(r: Rule): string {
  return `${r.direction === 'in' ? '入站' : '出站'} ${r.ports}/${r.protocol}`
}
/** 白名单模型：删除放行即禁用；确认文案不再随默认策略分叉写"会补拒绝规则"。 */
function deleteDetail(r: Rule): string {
  const label = ruleLabel(r)
  if (r.action === 'allow') {
    return `将删除放行规则 ${label}。入站默认拒绝，删除后该端口立即不可访问，等同禁用；若规则写入失败会自动恢复原规则。`
  }
  return `将删除已有规则 ${label}（${r.action}）。若规则写入失败会自动恢复原规则。`
}

async function doDelete() {
  const r = delTarget.value
  if (!r) return
  // 关框后 delTarget 就清空了，提示文案必须先从规则上取下来（规则无 name，用方向+端口/协议）
  const label = ruleLabel(r)
  const wasAllow = r.action === 'allow'
  busy.value = true
  try {
    await api.del(API.firewall.removeRule(r.id))
    delTarget.value = null
    toast(wasAllow ? `已禁用端口 ${r.ports}` : `已删除规则 ${label}`)
    await load()
  // 失败也关框：否则确认框继续盖着、错误在遮罩后，用户只看到「点了没反应」
  } catch (e) { delTarget.value = null; toast(`删除规则失败：${errorText(e)}`, 'err') }
  finally { busy.value = false }
}

// ── fail2ban 入侵防御（独立能力位 fail2ban.manage 门控；按 fail2ban-client 是否安装判定，与防火墙后端正交）──
interface Jail {
  name: string; enabled: boolean
  currently_failed: number; total_failed: number; banned: number
  banned_ips: string[]
}
const f2b = ref<{ available: boolean; active: boolean; jails: Jail[] } | null>(null)
const f2bError = ref('')
const f2bBusy = ref(false)
const jailBusy = ref<string | null>(null)   // 正在切换的 jail 名
const unbanBusy = ref<string | null>(null)  // 正在解封的 `${jail}|${ip}`

async function loadFail2ban() {
  f2bError.value = ''
  if (!auth.supported(CAP.FAIL2BAN)) return
  f2bBusy.value = true
  try {
    const r = await api.get<{ available: boolean; active: boolean; jails: Jail[] }>(API.firewall.fail2ban())
    f2b.value = { available: r.available, active: r.active, jails: r.jails ?? [] }
  } catch (e) {
    // 未装 fail2ban-client 时后端返 501：不当硬错误，降级为「未安装」空态
    if (isUnsupported(e)) f2b.value = { available: false, active: false, jails: [] }
    else f2bError.value = errorText(e)
  } finally { f2bBusy.value = false }
}

// 启停某 jail：读取复选框当前值（:checked + @change，避免 v-model 竞态），失败时回滚
async function toggleJail(j: Jail, e: Event) {
  const cb = e.target as HTMLInputElement
  const want = cb.checked
  const prev = j.enabled
  jailBusy.value = j.name
  try {
    await api.post(API.firewall.fail2banJail(), { name: j.name, enabled: want })
    j.enabled = want
    toast(`已${want ? '启用' : '停用'} jail「${j.name}」`)
  } catch (err) {
    // :checked 单向绑定：j.enabled 仍是 prev，Vue 不重绘 DOM，须显式把勾选框拨回，
    // 否则 UI 显示已开启但后端未改——安全开关尤其不能"撒谎"。
    cb.checked = prev
    j.enabled = prev
    f2bError.value = errorText(err)
  } finally { jailBusy.value = null }
}

// 解封某 jail 下指定 IP（截断封禁，不影响其它 IP）
async function unban(jail: string, ip: string) {
  const key = `${jail}|${ip}`
  unbanBusy.value = key
  try {
    await api.post(API.firewall.fail2banUnban(), { jail, ip })
    const j = f2b.value?.jails.find(x => x.name === jail)
    if (j) { j.banned_ips = j.banned_ips.filter(x => x !== ip); j.banned = Math.max(0, j.banned - 1) }
    toast(`已解封 ${ip}（${jail}）`)
  } catch (e) { f2bError.value = errorText(e) }
  finally { unbanBusy.value = null }
}

// jail 封禁参数（运行期值；面板不写 jail.local，重启后回落）
interface JailParams {
  jail: string; maxretry: number; bantime: number; findtime: number; persistent: boolean
}
const paramsJail = ref<string | null>(null)
const paramsDraft = ref({ maxretry: 5, bantime: 600, findtime: 600 })
const paramsBusy = ref(false)
const paramsError = ref('')

async function openParams(j: Jail) {
  if (paramsJail.value === j.name) { paramsJail.value = null; return }
  paramsError.value = ''
  paramsBusy.value = true
  try {
    const r = await api.get<JailParams>(API.firewall.fail2banParams(j.name))
    paramsDraft.value = { maxretry: r.maxretry, bantime: r.bantime, findtime: r.findtime }
    paramsJail.value = j.name
  } catch (e) { f2bError.value = errorText(e) }
  finally { paramsBusy.value = false }
}

async function saveParams(j: Jail) {
  paramsBusy.value = true
  paramsError.value = ''
  try {
    await api.post(API.firewall.fail2banParamsSave(), { jail: j.name, ...paramsDraft.value })
    toast(`已更新 jail「${j.name}」的封禁参数`)
    paramsJail.value = null
  } catch (e) { paramsError.value = errorText(e) }
  finally { paramsBusy.value = false }
}

onMounted(() => { load(); loadFail2ban() })
</script>

<template>
  <!-- 刻意不用 .list-fill 整页定高：本页上方有「端口规则」表单与「入站生效状态」两个
       常驻卡，定高会把规则表压到只剩一行（.shell:has(.list-fill) 还会锁死 100vh 不让
       整页滚动）。保留普通滚动页，表格由 .content .t-scroll 的 max-height 自身限高。 -->
  <div>
    <div class="tools-row">
      <div>
        <!-- 无可用后端时 `active/backend` 从未被赋值（请求被门控挡掉），此时若照常渲染
             「未启用 / 后端：—」，会被读成"防火墙关了，点『启用』就行"——而真实情况是
             根本没有受支持的后端。故不支持时给出「不可用」，原因交给下方 EmptyState 说明。 -->
        <template v-if="auth.supported(CAP.FIREWALL_MANAGE)">
          <span class="badge" :class="!loaded ? 'badge-warn' : (active ? 'badge-ok' : 'badge-danger')">{{ !loaded ? '状态未知' : (active ? '已启用' : '未启用') }}</span>
          <span class="badge">防火墙引擎：{{ fwBackendLabel(backend) }}</span>
        </template>
        <span v-else class="badge">不可用</span>
      </div>
      <span class="spacer" />
      <button class="btn-ghost" :disabled="busy || !canManage || !loaded"
        :title="!loaded ? '状态未知，请点刷新重试' : (canManage ? '' : '无 firewall.manage 权限')"
        @click="toggleActive">{{ !loaded ? '状态未知' : (active ? '关闭' : '启用') }}</button>
      <RefreshBtn :disabled="busy" @click="load" />
    </div>

    <EmptyState v-if="!auth.supported(CAP.FIREWALL_MANAGE)"
      title="未检测到受支持的防火墙后端"
      hint="面板不会自行创建防火墙规则"
      :reason="auth.capabilities[CAP.FIREWALL_MANAGE]?.reason ?? undefined" />

    <template v-else>
      <p v-if="error" class="err" role="alert">{{ error }}<button class="btn-ghost btn-sm err-retry" type="button" @click="load">重试</button></p>
      <p v-if="warn" class="warn" role="status">⚠ {{ warn }}</p>

      <section class="card" ref="allowCard">
        <div class="sec-head"><Icon name="firewall" :size="16" /> 端口规则
          <HintTip wide label="端口规则说明">
            <p><b>端口只有放行与未放行</b>：入站默认拒绝，只有这里显式放行的端口可访问，删除放行记录即禁用该端口。</p>
            <p>改 SSH 端口会放行新端口并删除旧端口放行；变更前自动快照，失败全程回滚。</p>
          </HintTip>
        </div>
        <div class="row">
          <label class="fw-form-port" :class="{ 'has-err': !!fieldErrs.ports }">端口
            <input v-model="ports" placeholder="80,443 或 8000-8100" :aria-invalid="!!fieldErrs.ports"
              @input="clearFieldErr('ports')" />
            <span v-if="fieldErrs.ports" class="field-err" role="alert">{{ fieldErrs.ports }}</span>
          </label>
          <label class="fw-form-src" :class="{ 'has-err': !!fieldErrs.source }">来源（可选）
            <input v-model="source" placeholder="0.0.0.0/0 或留空" :aria-invalid="!!fieldErrs.source"
              @input="clearFieldErr('source')" />
            <span v-if="fieldErrs.source" class="field-err" role="alert">{{ fieldErrs.source }}</span>
          </label>
          <label class="fw-form-cmt">备注
            <input v-model="comment" placeholder="web" />
          </label>
          <button class="btn-primary" :disabled="busy || !canManage || !active || !ports"
            :title="!canManage ? '无 firewall.manage 权限'
              : !active ? '防火墙未启用：请先启用，再添加放行规则'
              : (ports ? '' : '先填写端口')" @click="prepareApply">应用</button>
        </div>
        <!-- 仅归属不到某个输入框的错误（无权限等）走整段条；字段校验就近挂在上方各输入框下。 -->
        <p v-if="allowErr" class="err" role="alert">{{ allowErr }}</p>
      </section>

      <!-- 入站生效状态：回答「为什么规则列表里没有 22」。这些是只读观察值，不是可删除的规则。 -->
      <section class="card exposure-card">
        <div class="sec-head"><Icon name="shield" :size="16" /> 入站生效状态
          <HintTip wide label="入站生效状态说明">
            <p><b>白名单模型</b>：端口只有「已放行」与「未放行（即禁用）」两种状态；删除放行记录后该端口立即不可访问，要恢复只需重新放行。</p>
          </HintTip>
        </div>
        <p class="exposure-policy" :class="policyKind(defaultPolicy) === 'accept' ? 'is-open' : ''">
          <template v-if="loaded && !active">入站默认策略：<b>未启用防火墙</b>——本机当前没有生效的入站拦截策略；下方端口是否可从外部访问请以云安全组等外部策略为准。</template>
          <template v-else-if="policyKind(defaultPolicy) === 'accept'">⚠ 入站默认策略：<b>放行（accept）</b>——下方规则表未列出的端口默认可访问，包括当前 SSH 端口。</template>
          <template v-else-if="policyKind(defaultPolicy) === 'deny'">入站默认策略：<b>拒绝（{{ defaultPolicy }}）</b>——只有下方显式放行的端口可访问，不显式允许即禁用。</template>
          <template v-else>入站默认策略：<b>读不到</b>——无法判断未列端口状态，请以服务器实际配置为准。</template>
        </p>
        <!-- 白名单模型说明已收进标题旁的气泡（HintTip wide），不再常驻占版面；
             下方这行是本机监听端口 chips 的标题，含行为测试钉住的「只读 / 不对应规则」，保留可见。 -->
        <template v-if="listeningRows.length">
          <p class="exposure-label">本机对外监听的端口（只读，不对应规则）：</p>
          <div class="exposure-chips">
            <span v-for="row in listeningRows" :key="row.port" class="exposure-chip">
              <b class="mono">{{ row.port }}</b>
              <span :class="portExposureLabel(row.exposure).tone === 'dim' ? 'badge' : `badge-${portExposureLabel(row.exposure).tone}`">{{ portExposureLabel(row.exposure).text }}</span>
            </span>
          </div>
        </template>
        <p v-else class="tip">读不到本机监听端口（ss 不可用或执行失败），无法列出当前暴露面。</p>
      </section>

      <!-- 卡片按原始规则数渲染：搜不到时表体给独立空态，搜索框仍在，用户能就地清空 -->
      <div class="card flush toolbar-card" v-if="rules.length">
        <div class="card-toolbar">
          <span class="count">
            <template v-if="q.trim()">找到 {{ filteredRules.length }} / 共 {{ rules.length }} 条规则</template>
            <template v-else>共 {{ rules.length }} 条规则</template>
          </span>
          <span class="spacer" />
          <input v-model="q" class="filter" type="search" autocomplete="off" placeholder="搜索端口 / 来源 / 备注…"
            aria-label="搜索防火墙规则" />
          <button v-if="q" class="btn-ghost btn-sm" type="button" title="清空搜索" @click="q = ''">清空</button>
        </div>
        <div class="t-scroll">
        <table class="fixed" v-table-nav>
          <!-- 列宽（站点表范式）：来源为唯一弹性列；方向列窄屏隐藏（.col-opt，恒为入站/出站枚举）。 -->
          <colgroup>
            <col class="w-fwport" /><col class="w-fwproto" /><col class="w-fwact" /><col class="w-fwdir" /><col class="w-fwsrc" /><col class="w-fwcmt" /><col class="w-fwown" /><col class="w-fwacts" />
          </colgroup>
          <thead><tr>
            <SortTh label="端口" :active="isSorted('ports')" :dir="sortDir" @sort="toggleSort('ports')" />
            <SortTh label="协议" :active="isSorted('protocol')" :dir="sortDir" @sort="toggleSort('protocol')" />
            <SortTh label="动作" :active="isSorted('action')" :dir="sortDir" @sort="toggleSort('action')" />
            <SortTh class="col-opt" label="方向" :active="isSorted('direction')" :dir="sortDir" @sort="toggleSort('direction')" />
            <SortTh label="来源" :active="isSorted('source')" :dir="sortDir" @sort="toggleSort('source')" />
            <SortTh label="备注" :active="isSorted('comment')" :dir="sortDir" @sort="toggleSort('comment')" />
            <SortTh label="归属" :active="isSorted('panel_managed')" :dir="sortDir" @sort="toggleSort('panel_managed')" />
            <th />
          </tr></thead>
          <tbody>
            <tr v-for="r in pageRows" :key="r.id">
              <td class="mono">{{ r.ports }}</td>
              <td>{{ fwProtocolLabel(r.protocol) }}</td>
              <td><span class="badge" :class="r.action === 'allow' ? 'badge-ok' : 'badge-danger'">{{ fwActionLabel(r.action) }}</span></td>
              <td class="col-opt">{{ r.direction === 'in' ? '入站' : '出站' }}</td>
              <td class="mono">{{ r.source ?? '任意' }}</td>
              <td class="dim ellipsis-col" :title="r.comment ?? ''">{{ r.comment ?? '—' }}</td>
              <td class="nowrap">
                <span v-if="r.panel_managed" class="badge">面板管理</span>
                <span v-else class="badge" title="面板不会删除用户自建规则">用户自建</span>
              </td>
              <td class="nowrap">
                <button class="btn-ghost btn-sm danger"
                  :disabled="busy || !canManage || !r.panel_managed || isCurrentSshAllow(r)"
                  :title="!r.panel_managed ? '用户自建规则不可删除'
                    : isCurrentSshAllow(r) ? SSH_DISABLE_HINT : '删除此规则（删除放行即禁用该端口）'"
                  aria-label="删除"
                  @click="askDelete(r)">
                  <Icon name="trash" :size="14" /><span class="tool-label">删除</span>
                </button>
              </td>
            </tr>
            <tr v-if="!pageRows.length"><td colspan="8">
              <EmptyState :title="`没有匹配「${q.trim()}」的规则`"
                hint="换个关键词，或清空搜索查看全部规则。">
                <template #cta>
                  <button class="btn-ghost" type="button" @click="q = ''">清空搜索</button>
                </template>
              </EmptyState>
            </td></tr>
          </tbody>
        </table>
        </div>
        <TablePager :total="total" :page="page" :size="size" :page-count="pageCount"
          @update:page="gotoPage" @update:size="changeSize" />
      </div>
      <EmptyState v-else-if="!rules.length" title="暂无规则">
        <template #cta>
          <button class="btn-primary" :disabled="!canManage"
            :title="canManage ? '' : '无 firewall.manage 权限'" @click="focusAllow">放行第一个端口</button>
        </template>
      </EmptyState>

    </template>

    <!-- fail2ban 入侵防御：独立能力位 fail2ban.manage 门控（按 fail2ban-client 是否安装判定，与防火墙后端正交）；未装时 f2b.available=false 走空态。
         必须在「防火墙不支持」的 v-else 之外——它是独立能力位，不能让防火墙后端缺失把它一起隐藏。 -->
    <section class="card f2b" v-if="auth.supported(CAP.FAIL2BAN)">
      <div class="sec-head"><Icon name="shield" :size="16" /> fail2ban 入侵防御
        <span v-if="f2b" class="badge" :class="f2b.active ? 'badge-ok' : ''">{{ f2b.active ? '运行中' : '未运行' }}</span>
      </div>

      <p v-if="f2bError" class="err" role="alert">{{ f2bError }}</p>

      <template v-if="f2b && f2b.available">
        <EmptyState v-if="!f2b.jails.length" title="尚未启用任何 jail"
          hint="安装 fail2ban 后通常需在 jail.local 中启用具体服务（如 sshd）才会开始监控。" />
        <div v-else class="f2b-list">
          <div class="f2b-jail" v-for="j in f2b.jails" :key="j.name">
            <div class="f2b-jail-head">
              <span class="mono f2b-name">{{ j.name }}</span>
              <span class="f2b-stats dim">失败 {{ j.currently_failed }} / 累计 {{ j.total_failed }} · 封禁 {{ j.banned }}</span>
              <span class="spacer" />
              <button class="btn-ghost btn-sm" type="button" :disabled="!canF2b || paramsBusy"
                :title="`配置 ${j.name} 的封禁参数`" @click="openParams(j)">
                {{ paramsJail === j.name ? '收起' : '参数' }}
              </button>
              <label class="switch-row">
                <span class="switch">
                  <input type="checkbox" :checked="j.enabled" :disabled="!canF2b || jailBusy === j.name"
                    @change="toggleJail(j, $event)" /><i />
                </span>
              </label>
            </div>
            <div v-if="paramsJail === j.name" class="f2b-params">
              <label>失败次数 <input v-model.number="paramsDraft.maxretry" type="number" min="1" max="10000" /></label>
              <label>封禁秒数 <input v-model.number="paramsDraft.bantime" type="number" min="1" max="2592000" /></label>
              <label>统计窗口 <input v-model.number="paramsDraft.findtime" type="number" min="1" max="2592000" /></label>
              <button class="btn-primary btn-sm" type="button" :disabled="!canF2b || paramsBusy"
                @click="saveParams(j)">保存</button>
              <HintTip text="仅运行期生效；重启 fail2ban 后回落 jail.local。" label="封禁参数生效范围说明" />
              <p v-if="paramsError" class="err" role="alert">{{ paramsError }}</p>
            </div>
            <div class="f2b-ips" v-if="j.banned_ips.length">
              <span class="dim tiny">已封禁：</span>
              <span class="ip-chip" v-for="ip in j.banned_ips" :key="ip">
                <span class="mono">{{ ip }}</span>
                <button class="ip-x" type="button" :disabled="!canF2b || unbanBusy === `${j.name}|${ip}`"
                  :aria-label="`解封 ${ip}`" :title="`解封 ${ip}`" @click="unban(j.name, ip)">
                  <Icon name="close" :size="12" />
                </button>
              </span>
            </div>
          </div>
        </div>
      </template>

      <EmptyState v-else-if="f2b && !f2b.available" title="未检测到 fail2ban"
        hint="本机未安装 fail2ban-client，无法在此管理入侵封禁。装好后刷新即可。" />
      <p v-else-if="f2bBusy" class="tip">加载中…</p>
    </section>

    <ConfirmDialog :open="confirmOn" danger title="启用防火墙（默认拒绝）"
      detail="启用后只有下方显式放行的端口可访问；当前正在监听但未放行的端口会立即断开，包括站点/数据库端口。面板会自动放行自身与 SSH 端口，请确认已放行业务端口。"
      @confirm="setActive(true)" @cancel="confirmOn = false" />

    <ConfirmDialog :open="confirmOff" danger title="关闭防火墙"
      detail="关闭后面板创建的所有放行规则将不再生效，正在放行的端口（含 SSH）会随后端策略变化，可能导致无法远程连接。请确认你了解此操作的后果。"
      @confirm="setActive(false)" @cancel="confirmOff = false" />

    <ConfirmDialog :open="!!delTarget" danger
      :title="delTarget?.action === 'allow' ? '删除放行即禁用端口' : '删除防火墙规则'"
      :detail="delTarget ? deleteDetail(delTarget) : ''"
      @confirm="doDelete" @cancel="delTarget = null" />

    <ConfirmDialog :open="confirmAllow" :danger="allowDanger" :title="allowTitle"
      :detail="allowSummary"
      @confirm="apply" @cancel="confirmAllow = false" />

    <!-- ⚠️ 此前这里还挂着**第二个**同样 `:open="confirmOff"` 的确认框（detail 与
         @confirm 各不相同）：点一次「关闭」会同时弹两个矛盾的确认框——一个说
         「规则将不再生效、可能影响 SSH」，另一个说「所有端口直接暴露」。而后者
         的 @confirm 又回调 `toggleActive`，该函数在 active 为真时只会再把
         confirmOff 置回 true，等于点了没反应。保留上面那条（文案更准确、直接调
         setActive(false)），删掉这一个。 -->
  </div>
</template>

<style scoped>
/* 规则表列宽（站点表范式）：实测内容宽 + 唯一弹性列，禁百分比。
   百分比会让弹性列在宽屏吸走全部余量（实测 1440 下来源 360px 全是空白、
   1024 下动作被压到 59.5px 截断「拒绝并回复」）。按字体实测的内容需求
   （含 26px 单元格 padding）定固定列：端口 41 / 协议 27 / 动作 27 /
   方向 27 / 归属 54，各留排序箭头与徽章余量；来源承载 CIDR 作唯一弹性列。 */
col.w-fwport { width: 88px; }
col.w-fwproto { width: 70px; }
col.w-fwact { width: 74px; }
col.w-fwdir { width: 66px; }
col.w-fwsrc { width: auto; }
col.w-fwcmt { width: 110px; }
col.w-fwown { width: 100px; }
col.w-fwacts { width: 100px; }
/* 宽屏档（>=1440）：8 列全定宽，避免来源列独吞余量（实测仅定宽时 1920 下来源
   涨到 1004px、全是空白）。table-layout:fixed 下 Chrome 把容器余量按这些宽度
   等比分给每一列（同 WafView 的成熟做法），各列一起放大而不失衡。
   ⚠ 断点与列宽绑定：总和 1120px <= 1440 视口实测表宽 1150px，否则这一档横滚；
   ⚠ 基础档必须排在 @media 之前：scoped 编译后特异性相同、谁在后谁赢。 */
@media (min-width: 1440px) {
  col.w-fwport { width: 112px; }
  col.w-fwproto { width: 88px; }
  col.w-fwact { width: 88px; }
  col.w-fwdir { width: 80px; }
  col.w-fwsrc { width: 320px; }
  col.w-fwcmt { width: 150px; }
  col.w-fwown { width: 110px; }
  col.w-fwacts { width: 100px; }
}

/* 表单行四列按内容需求分配，不再 flex:1 均分（1440 下四列各 254px）：
   动作最长选项实测只需 147px，端口 placeholder 需 147px、实际输入常更长，
   备注实际输入典型 143px。用相对权重让窄屏自动收敛——实测三档：
     1440 → 305 / 226 / 305
     1280 → 257 / 190 / 257
     1024 → 160 / 140 / 160（来源触到全局 min-width:140px 下限）
   白名单模型下不再有动作列：表单只放行，禁用走删除放行记录。 */
.row > label.fw-form-port { flex: 1.35 1 0%; }
.row > label.fw-form-src  { flex: 1 1 0%; }
.row > label.fw-form-cmt  { flex: 1.35 1 0%; }

/* 入站生效状态：只读观察值，与下方「可编辑规则表」视觉上明确分开 */
.exposure-card .sec-head { margin-bottom: 8px; }
.exposure-policy { margin: 0 0 8px; padding: 8px 10px; border-radius: var(--radius-sm); background: var(--c-surface-2); font-size: var(--fs-13); color: var(--c-text-dim); line-height: 1.5; }
.exposure-policy.is-open { background: var(--c-primary-soft); color: var(--c-primary); }
.exposure-label { margin: 0 0 8px; font-size: var(--fs-13); color: var(--c-text-dim); }
.exposure-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.exposure-chip { display: inline-flex; align-items: center; gap: 6px; padding: 5px 9px; border: 1px solid var(--c-border); border-radius: var(--radius-sm); font-size: var(--fs-12); }
.exposure-chip .mono { font-weight: 600; }

/* ── fail2ban 入侵防御 ── */
.f2b-list { display: flex; flex-direction: column; gap: 10px; }
.f2b-jail { border: 1px solid var(--c-border); border-radius: var(--radius-sm); padding: 10px 12px; background: var(--c-surface-2); }
.f2b-jail-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.f2b-name { font-weight: 600; font-size: var(--fs-13); }
.f2b-stats { font-size: var(--fs-12); }
.f2b-ips { margin-top: 8px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.f2b-params { margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--c-border); display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.f2b-params label { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-13); color: var(--c-text-dim); }
.f2b-params input { width: 96px; }
.ip-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 4px 2px 8px; border: 1px solid var(--c-border-strong); border-radius: 999px; background: var(--c-bg); font-size: var(--fs-12); }
.ip-x { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border: 0; border-radius: 50%; background: transparent; color: var(--c-text-dim); cursor: pointer; }
/* 命中区扩到 28×28（16 + 2×6），视觉圆圈仍是 16px；伪元素随按钮一起接收点击。 */
.ip-x::after { content: ''; position: absolute; inset: -6px; }
.ip-x:hover:not(:disabled) { background: var(--c-danger-soft); color: var(--c-danger); }
.ip-x:disabled { opacity: .5; cursor: not-allowed; }

/* 开关（与 CronView / SitesView 自动续期同一套外观：实心主色底 + 白滑块 42×24） */
.switch-row { display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-13); color: var(--c-text-dim); cursor: pointer; user-select: none; }
/* 开关样式统一走 main.css 全局 .switch（42×24，input+i 结构）；本视图标记
   <span class="switch"><input><i></i></span> 与之兼容，不再私有重定义。 */
</style>
