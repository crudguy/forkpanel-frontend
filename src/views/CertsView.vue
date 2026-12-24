<script setup lang="ts">
/**
 * 证书总览（全局统一管理入口）。
 *
 * 与 WAF 同构：单站 SSL 配置入口在「网站 → 编辑站点」弹窗里，本页把全部站点的
 * 证书收到一屏——可就地续期 / 删除 / 开关自动续期，并提供全局「申请证书」（选站点 + 方式）
 * 与「下载根证书」入口（全局动作，零站点也能进，修复此前根 CA 被埋进站点弹窗的短板）。
 *
 * 能力门控（与 SitesView 一致，请求前判定）：
 * - 菜单可见用 `site.view`（证书归属站点，恒可达）；页内动作按 `ssl.manage` 置灰。
 * - SSL 真正可用的判据在 `composables/sslGate.ts`（与站点表单同一份），本页不重写规则。
 */
import { ref, onMounted, computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, errorText, isUnsupported } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import {
  CAP, certLevel, certSourceLabel, fmtDate,
  type Cert, type RenewSweep, type Site, type DnsCred,
} from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import Icon from '@/components/Icon.vue'
import HelpBtn from '@/components/HelpBtn.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import SortTh from '@/components/SortTh.vue'
import TablePager from '@/components/TablePager.vue'
import HelpDrawer from '@/components/HelpDrawer.vue'
import DnsCredSection from '@/components/DnsCredSection.vue'
import HintTip from '@/components/HintTip.vue'
import { toast } from '@/composables/useToast'
import { sslGate } from '@/composables/sslGate'
import { dns01Gate, providerLabel } from '@/composables/dnsCred'
import { useModal } from '@/composables/useModal'
import { useAsync } from '@/composables/useAsync'
import { useTableControls, type SortColumn } from '@/composables/useTableControls'
import { matchFields } from '@/composables/listSearch'

const auth = useAuthStore()
const certs = ref<Cert[]>([])
const sites = ref<Site[]>([])
const sweep = ref<RenewSweep>({ last_at: 0, last_queued: 0, next_at: 0 })
const { loading, error, run } = useAsync()
const busy = ref(false)
/** 帮助抽屉（A6）：页面头部「?」打开，承载证书与根 CA 的完整说明 */
const helpOpen = ref(false)

const canSsl = computed(() => auth.can('ssl.manage'))
const webSupported = computed(() => auth.supported(CAP.WEBSERVER_MANAGE))
const sslSupported = computed(() => auth.supported(CAP.SSL_ACME))
const selfSignedSupported = computed(() => auth.supported(CAP.SSL_SELFSIGNED))
// SSL 判据与站点表单同源（composables/sslGate.ts）：此处只做 store → 事实 的接线。
const sslState = computed(() => sslGate({
  webSupported: webSupported.value,
  sslSupported: sslSupported.value,
  selfSignedSupported: selfSignedSupported.value,
  canSsl: canSsl.value,
}))
const sslReady = computed(() => sslState.value.ready)
const sslHint = computed(() => sslState.value.hint)

async function load(silent = false) {
  await run(async () => {
    const [cs, ss] = await Promise.all([
      api.get<Cert[]>(API.certs.list()),
      api.get<Site[]>(API.sites.list()),
    ])
    certs.value = cs ?? []
    sites.value = ss ?? []
    try { sweep.value = await api.get<RenewSweep>(API.certs.renewSweep()) }
    catch { /* 扫描状态缺失不阻断证书列表 */ }
  }, undefined, { silent })
}
// 证书列表与 DNS 凭据**并行各自加载**：凭据失败不该把证书页打成错误态。
onMounted(() => { void load(); void loadDnsCreds() })

/** 反查域名所属站点名（一个域名一行，多域名站点会重复出现）。 */
function siteOf(domain: string): string {
  const s = sites.value.find(s => s.domains.includes(domain))
  return s ? s.name : '—'
}

// 全站表格约定：分页 + 排序走 useTableControls，页脚用 <TablePager>。
// 证书表一张证书绑定一个 domain（不是数组），故「域名」按 domain 字段比；
// 「站点」不是证书字段，用 siteOf(domain) 派生后比。到期/剩余都是时间序，
// 来源与自动续期按文本/布尔比。
// 默认排序取「剩余天数升序」：巡检时最该先处理的是**快到期**的证书，
// 按剩余天数排比按绝对到期日更直接对应用户眼前那一列（两者次序其实一致）。
const certSortCols: SortColumn<Cert>[] = [
  { key: 'domain', dir: 'asc', compare: (a, b) => (a.domain ?? '').localeCompare(b.domain ?? '') },
  { key: 'site', dir: 'asc', compare: (a, b) => siteOf(a.domain).localeCompare(siteOf(b.domain)) },
  { key: 'source', dir: 'asc', compare: (a, b) => (a.source ?? '').localeCompare(b.source ?? '') },
  { key: 'not_after', dir: 'desc', compare: (a, b) => (a.not_after ?? 0) - (b.not_after ?? 0) },
  { key: 'days_left', dir: 'asc', compare: (a, b) => (a.days_left ?? 0) - (b.days_left ?? 0) },
  { key: 'auto_renew', dir: 'asc', compare: (a, b) => Number(a.auto_renew) - Number(b.auto_renew) },
]
/**
 * 列表本地检索：域名是证书的主键，站点名由域名反查得到——两者都纳入，
 * 这样「按站点找它名下所有证书」与「按域名找单张」都能一次输入完成。
 */
const q = ref('')
const filteredCerts = computed(() => certs.value.filter(c => matchFields(q.value, [
  c.domain, siteOf(c.domain), certSourceLabel(c.source),
])))
const { size, page, pageCount, pageRows, total, sortDir, toggleSort, changeSize, gotoPage, isSorted } =
  useTableControls<Cert>({
    rows: filteredCerts, defaultSize: 100, defaultSort: { key: 'days_left', dir: 'asc' }, columns: certSortCols,
    persistKey: 'certs.list',
  })
/** 改搜索词回第一页 */
watch(q, () => { page.value = 1 })

// 根证书（全局动作，始终可达——零站点也能进）
function downloadCa() { window.location.href = API.certs.ca() }

// 续期 / 自动续期 / 删除
const delCert = ref<Cert | null>(null)
const delBox = ref<HTMLElement | null>(null)
async function renewCert(c: Cert) {
  busy.value = true; error.value = ''
  try {
    await api.post(API.certs.renew(c.id), {})
    toast(`已续期 ${c.domain} 的证书`)
  } catch (e) {
    if (isUnsupported(e)) toast('当前环境未接入证书续期能力', 'warn')
    // 写失败必须留在页面上：随后的静默刷新会把 error 清掉（此前续期失败完全静默）
    else toast(`续期 ${c.domain} 失败：${errorText(e)}`, 'err')
  } finally { busy.value = false; await load(true) }
}
async function setAutoRenew(c: Cert, val: boolean) {
  busy.value = true; error.value = ''
  try {
    await api.patch(API.certs.autoRenew(c.id), { enabled: val })
    c.auto_renew = val
    toast(`${c.domain} 自动续期已${val ? '开启' : '关闭'}`)
  } catch (e) {
    if (isUnsupported(e)) error.value = '当前环境未接入 ACME，无法自动续期'
    else error.value = errorText(e)
  // 写后一律静默重载：列表以服务端为准，而不是靠在本地改对象维持一致。
  // silent 不清 error，上面写的失败原因不会被这次刷新抹掉。
  } finally { busy.value = false; await load(true) }
}
async function doDeleteCert() {
  if (!delCert.value) return
  // 关框后 delCert 就清空了，提示文案必须先从证书上取下来
  const dom = delCert.value.domain
  busy.value = true; error.value = ''
  try {
    await api.del(API.certs.remove(delCert.value.id))
    delCert.value = null
    toast(`已删除证书 ${dom}`)
    await load()
  // 失败也要关框：否则确认框继续盖着、错误在遮罩后面，用户只看到「点了没反应」
  } catch (e) { delCert.value = null; toast(`删除失败：${errorText(e)}`, 'err') }
  finally { busy.value = false }
}

// 申请证书（选站点 + 方式 + email）。证书绑定 domain，故须先选站点。
// dns-01 额外需要 dns_provider（由 dnsGate 解析：只有一家可用时自动选中）。
const sslModal = ref<{
  siteId: number
  method: 'self-signed' | 'http-01' | 'dns-01'
  email: string
  dnsProvider: string
} | null>(null)
const sslBox = ref<HTMLElement | null>(null)
/** 申请弹窗自己的错误位：写页面级 error 会被遮罩挡在后面（与 SiteSslDialog 同口径）。 */
const sslErr = ref('')
/**
 * 已配置的 DNS 凭据（dns-01 的前提）。
 *
 * 独立加载 + **独立失败隔离**：凭据拉不到时只让 dns-01 不可用，
 * 不能连带把证书列表打成错误页（那会让「证书页坏了」的错觉盖住真实原因）。
 */
const dnsCreds = ref<DnsCred[]>([])
const dnsCredsErr = ref('')
async function loadDnsCreds() {
  dnsCredsErr.value = ''
  try {
    const r = await api.get<{ items: DnsCred[] }>(API.dns.creds())
    dnsCreds.value = r?.items ?? []
  } catch (e) {
    dnsCreds.value = []
    dnsCredsErr.value = errorText(e)
  }
}
const dnsCredSection = ref<{ reload: () => Promise<void> } | null>(null)
/** dns-01 在弹窗内的前置判定 */
const sslDnsGate = computed(() =>
  dns01Gate(dnsCreds.value, sslModal.value?.dnsProvider ?? ''),
)
function openApply() {
  sslErr.value = ''
  const first = sites.value[0]
  sslModal.value = {
    siteId: first ? first.id : 0,
    method: selfSignedSupported.value ? 'self-signed' : 'http-01',
    email: '',
    dnsProvider: '',
  }
}
/** 命令面板动作直达：Ctrl+K →「申请证书」跳到本页并带 ?action=issue-cert。 */
const route = useRoute()
watch(() => route.query.action, (a) => {
  if (a === 'issue-cert') openApply()
}, { immediate: true })
async function execSsl() {
  const m = sslModal.value
  if (!m || !m.siteId) return
  const site = sites.value.find(s => s.id === m.siteId)
  if (!site) return
  // ACME 必须有邮箱（http-01 与 dns-01 同一个账户）；缺了就明确报，不代填假地址
  const isAcme = m.method === 'http-01' || m.method === 'dns-01'
  if (isAcme && !m.email.trim()) { sslErr.value = 'ACME 签发需要账户邮箱'; return }
  // dns-01 缺凭据时提交，后端只会回"未找到凭据"——用户据此不知该去哪配。
  // 所以在请求之前就把缺口说出来。
  if (m.method === 'dns-01' && !sslDnsGate.value.ok) { sslErr.value = sslDnsGate.value.reason; return }
  busy.value = true; sslErr.value = ''; error.value = ''
  try {
    await api.post(API.sites.sslApply(site.id),
      {
        domains: site.domains,
        method: m.method,
        email: isAcme ? m.email.trim() : undefined,
        dns_provider: m.method === 'dns-01' ? (sslDnsGate.value.resolved || undefined) : undefined,
      })
    toast(m.method === 'self-signed'
      ? `已为 ${site.name} 签发面板自签证书`
      : `已提交 ${site.name} 的 ACME 签发任务`)
    sslModal.value = null
    // 一律重载（原先是「只有自签才刷」）：写操作后列表要反映服务端真值。
    // 按 method 分叉的刷新规则没人解释得清，新增方式时也必然被漏掉。
    await load(true)
  } catch (e) {
    if (isUnsupported(e)) toast('当前环境未接入证书签发能力（需 openssl 或 ACME）', 'warn')
    else sslErr.value = errorText(e)
  } finally { busy.value = false }
}

// 两个弹窗统一行为：Esc 关闭 + Tab 焦点陷阱 + 打开自动聚焦（与 SitesView 同款，审计 U1）。
// 证书页此前是裸 `v-if` + `@click.self`，键盘用户可 Tab 穿透且只能点「取消」关闭。
// 返回的 close 是**统一关闭出口**（离场动画 + 焦点返还）：X / 点遮罩 / 取消按钮都走它
const { close: closeSslModal } = useModal(() => !!sslModal.value, sslBox, () => (sslModal.value = null))
const { close: closeDelCert } = useModal(() => !!delCert.value, delBox, () => (delCert.value = null))
</script>

<template>
  <div class="view list-fill">
    <p v-if="error" class="err-bar" role="alert">
      <Icon name="alert" :size="15" class="ic" /><span>{{ error }}</span>
      <button class="btn-ghost btn-sm err-retry" type="button" @click="load()">重试</button>
    </p>

    <!-- 自动续期扫描状态（全局，非单站） -->
    <p v-if="sweep.last_at || sweep.next_at" class="sweep">
      <Icon name="clock" :size="14" />
      自动续期扫描：{{ sweep.last_at ? `上次 ${fmtDate(sweep.last_at)}` : '尚未运行' }} ·
      下次约 {{ sweep.next_at ? fmtDate(sweep.next_at) : '每日约 04:05' }}
      <span v-if="sweep.last_queued > 0"> · 上次入队 {{ sweep.last_queued }} 张</span>
    </p>

    <!-- DNS 凭据（dns-01 的前提）。固定条带一律放在主列表卡之前：本页整页定高、
         分页条要贴页面底边，列表卡之后不能再踩一块常驻内容（否则分页条被顶高）。 -->
    <p v-if="dnsCredsErr" class="err-bar" role="alert">
      <Icon name="alert" :size="15" class="ic" /><span>DNS 凭据读取失败：{{ dnsCredsErr }}</span>
      <button class="btn-ghost btn-sm err-retry" type="button" @click="loadDnsCreds">重试</button>
    </p>
    <DnsCredSection ref="dnsCredSection" :can-manage="canSsl" @changed="loadDnsCreds" />

    <div v-if="loading && !certs.length" class="skeleton box" />
    <EmptyState v-else-if="!certs.length && !error" title="暂无证书"
      hint="先在「网站」建站并申请证书，或用下方按钮直接申请">
      <template #cta>
        <RouterLink v-if="!sites.length" class="btn-primary" to="/sites">去建站</RouterLink>
        <button v-else class="btn-primary" :disabled="!sslReady" :title="sslHint" @click="openApply">申请证书</button>
      </template>
    </EmptyState>

    <div v-else-if="certs.length" class="card flush toolbar-card list-card">
      <div class="card-toolbar">
        <span class="count">
          <template v-if="q.trim()">找到 {{ filteredCerts.length }} / 共 {{ certs.length }} 张证书</template>
          <template v-else>共 {{ certs.length }} 张证书</template>
        </span>
        <span class="spacer" />
        <input v-model="q" class="filter" type="search" autocomplete="off" placeholder="搜索域名 / 站点…"
          aria-label="搜索证书" />
        <button v-if="q" class="btn-ghost btn-sm" type="button" title="清空搜索" @click="q = ''">清空</button>
        <HelpBtn title="证书说明" aria-label="证书说明" :expanded="helpOpen" @click="helpOpen = true" />
        <!-- 下载根证书：全局动作，始终可达（零站点也能进）；下载后需自行导入才会消除告警 -->
        <button class="btn-ghost btn-sm" title="下载后需自行导入系统/浏览器才会消除 HTTPS 告警" aria-label="下载根证书" @click="downloadCa">
          <Icon name="shield" :size="15" /><span class="tool-label">下载根证书</span>
        </button>
        <RefreshBtn :disabled="busy" sm @click="load()" />
        <button class="btn-primary" :disabled="!sslReady" :title="sslReady ? '为某站点申请证书' : sslHint" @click="openApply">
          <Icon name="plus" :size="15" /> 申请证书
        </button>
      </div>
      <!-- 横滚只发生在表格上：卡片已改 overflow:hidden，否则窄屏横滚会把工具条一起带走 -->
      <div class="t-scroll">
      <table class="fixed" aria-label="证书列表" v-table-nav>
        <!-- 证书表列宽独立一套（与站点表互不干扰）：域名弹性吸收剩余，其余固定。 -->
        <colgroup>
          <col class="cert-dom" /><col class="cert-site" /><col class="cert-src" /><col class="cert-exp" /><col class="cert-left" /><col class="cert-auto" /><col class="cert-acts" />
        </colgroup>
        <!-- 数据列用 SortTh（组件输出的 <th> 不带 scope；表头语义仍由 thead 成立，
             不为保留 scope 放弃可排序）。.col-opt 标记次要列，窄屏由公共规则隐藏 -->
        <thead>
          <tr>
            <SortTh label="域名" :active="isSorted('domain')" :dir="sortDir" @sort="toggleSort('domain')" />
            <SortTh class="col-opt" label="站点" :active="isSorted('site')" :dir="sortDir" @sort="toggleSort('site')" />
            <SortTh class="col-opt" label="来源" :active="isSorted('source')" :dir="sortDir" @sort="toggleSort('source')" />
            <SortTh label="到期" :active="isSorted('not_after')" :dir="sortDir" @sort="toggleSort('not_after')" />
            <SortTh label="剩余" :active="isSorted('days_left')" :dir="sortDir" @sort="toggleSort('days_left')" />
            <SortTh label="自动续期" :active="isSorted('auto_renew')" :dir="sortDir" @sort="toggleSort('auto_renew')" />
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in pageRows" :key="c.id">
            <td class="mono ellipsis" :title="c.domain">{{ c.domain }}</td>
            <td class="ellipsis col-opt" :title="siteOf(c.domain)">{{ siteOf(c.domain) }}</td>
            <td class="col-opt">{{ certSourceLabel(c.source) }}</td>
            <td class="mono dim">{{ fmtDate(c.not_after) }}</td>
            <td :class="certLevel(c.days_left)">{{ c.days_left === null ? '—' : `${c.days_left} 天` }}</td>
            <td>
              <!-- 自动续期只对 ACME 有意义（后端 cert_auto_renew 对其余来源明确 400）。
                   自签 / 手动证书没有可交互的 CA，给开关就是「看起来能点、点了报错」——
                   改为不可点的 — 并把原因写进 title（与 SiteFormDialog 的 v-if 同口径）。 -->
              <span v-if="c.source === 'acme'" class="switch" :title="sslSupported ? '到期前 30 天内自动续期' : '需 ACME 支持'">
                <input type="checkbox" :checked="c.auto_renew" :disabled="!sslReady || busy"
                  @change="setAutoRenew(c, ($event.target as HTMLInputElement).checked)" />
                <i />
              </span>
              <span v-else class="dim" title="自签 / 手动证书没有可交互的 CA，无法自动续期；到期前请手动点「续期」">—</span>
            </td>
            <td class="col-actions">
              <button class="btn-ghost btn-sm" :disabled="!sslReady || busy" :title="sslReady ? '续期' : sslHint" @click="renewCert(c)">
                <Icon name="refresh" :size="13" /><span class="tool-label">续期</span>
              </button>
              <button class="btn-ghost btn-sm danger" :disabled="!canSsl || busy" :title="canSsl ? '删除' : '无 ssl.manage 权限'" @click="delCert = c">
                <Icon name="trash" :size="13" /><span class="tool-label">删除</span>
              </button>
            </td>
          </tr>
          <tr v-if="!pageRows.length"><td colspan="7">
            <EmptyState :title="`没有匹配「${q.trim()}」的证书`"
              hint="换个关键词，或清空搜索查看全部证书。">
              <template #cta>
                <button class="btn-ghost" type="button" @click="q = ''">清空搜索</button>
              </template>
            </EmptyState>
          </td></tr>
        </tbody>
      </table>
      </div>
      <!-- 分页脚：放在 .t-scroll 之外、同一张卡片内；可见性由组件自判 -->
      <TablePager :total="total" :page="page" :size="size" :page-count="pageCount"
        @update:page="gotoPage" @update:size="changeSize" />
    </div>

    <!-- 完整说明收进帮助抽屉（A6）：页面流里不再铺长文；「?」在列表卡顶栏 -->
    <HelpDrawer :open="helpOpen" title="证书说明" @close="helpOpen = false">
      <p>证书按站点管理：单个站点的申请与查看在「网站 → 编辑站点」里完成；本页汇总<b>所有站点</b>的证书，便于统一查看到期时间和续期。</p>
      <h4>下载根证书</h4>
      <p>面板自签的站点证书都由<b>本机这一张根证书</b>签发。浏览器只信任已装入信任库的根证书，直接访问会提示「非私密连接」，<b>不是面板故障</b>。<b>导入一次</b>即可：这张根证书签发的本地站点（含以后新建的）都会自动受信。<b>首次部署、还没建站时也建议先完成这步。</b></p>
      <p class="hint-note is-warn">
        <Icon name="alert" :size="14" class="ic" />
        <span>根证书仅用于本机开发。<b>不要</b>装到不受你控制的机器上——装上等于信任它签发的所有证书。</span>
      </p>
      <div class="ca-steps">
        <div class="ca-step">
          <div class="ca-step-h">① 下载</div>
          <p>点顶栏「下载根证书」下载 <code>forkpanel-local-ca.crt</code>。</p>
        </div>
        <div class="ca-step">
          <div class="ca-step-h">② 装入信任库</div>
          <p><b>Debian / Ubuntu 系统级</b>（curl、wget 与部分 Chromium 读系统库）：</p>
          <pre class="ca-code">sudo cp forkpanel-local-ca.crt /usr/local/share/ca-certificates/forkpanel-local-ca.crt
sudo update-ca-certificates</pre>
          <p><b>Firefox</b> 用自带信任库，系统级导入对它无效：设置 → 隐私与安全 → 证书 → 查看证书 → 证书颁发机构 → 导入，选中文件并勾选<b>「信任由此 CA 标识的网站」</b>。</p>
          <p><b>Chrome / Chromium</b>：设置 → 隐私和安全 → 安全 → 管理证书 → 受信任的根证书颁发机构 → 导入（Linux 上通常装完系统级后重启浏览器即可）。</p>
        </div>
        <div class="ca-step">
          <div class="ca-step-h">③ 验证</div>
          <pre class="ca-code">curl --cacert forkpanel-local-ca.crt -I https://127.0.0.1</pre>
          <p>返回 <code>HTTP/2 200</code> 且无证书告警即导入成功。浏览器需<b>完全退出后重开</b>才会重读信任库。</p>
        </div>
      </div>
      <h4>自动续期</h4>
      <p>由正规机构签发的证书会在到期前 30 天自动续期；自签证书可手动点「续期」重新签发。</p>
    </HelpDrawer>

    <!-- 申请证书弹窗 -->
    <Teleport to="body">
    <div v-if="sslModal" class="mask" @click.self="closeSslModal">
      <div ref="sslBox" class="modal" role="dialog" aria-modal="true" aria-label="申请证书">
        <div class="modal-head">
          <h3 class="modal-title">申请证书</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeSslModal">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <p v-if="sslErr" class="err-bar" role="alert">
          <Icon name="alert" :size="15" class="ic" /><span>{{ sslErr }}</span>
        </p>
        <label class="blk">站点
          <select v-model.number="sslModal.siteId" :disabled="!sites.length">
            <option v-for="s in sites" :key="s.id" :value="s.id">{{ s.name }}（{{ s.domains.join(', ') }}）</option>
          </select>
        </label>
        <div class="radios">
          <label :class="{ on: sslModal.method === 'self-signed' }">
            <input type="radio" value="self-signed" v-model="sslModal.method" :disabled="!selfSignedSupported" />
            <span><b>面板自签</b><HintTip text="本地根 CA 签发，导入根证书即可信任，无需公网" label="面板自签说明" /></span>
          </label>
          <label :class="{ on: sslModal.method === 'http-01' }">
            <input type="radio" value="http-01" v-model="sslModal.method" :disabled="!sslSupported" />
            <span><b>ACME http-01</b><HintTip text="可信证书，需公网 80 端口可达 + certbot" label="ACME http-01 说明" /></span>
          </label>
          <!-- dns-01：内网机 / 只开 443 / 域名暂未指向本机时唯一可行。
               凭据没配好时不置灰——灰掉会让用户完全不知道有这个选项；
               点进来看到"先去配凭据"的指引比一个灰单选更有用。 -->
          <label :class="{ on: sslModal.method === 'dns-01' }">
            <input type="radio" value="dns-01" v-model="sslModal.method" />
            <span><b>ACME dns-01</b><HintTip wide label="ACME dns-01 说明"
              text="用 DNS TXT 证明归属，不要求 80 可达；需先配 DNS 凭据"><p>用 DNS TXT 证明归属，<b>不要求 80 可达</b>；需先配 DNS 凭据</p></HintTip></span>
          </label>
        </div>
        <!-- 有凭据才给选择器；没凭据时下面那条提示已把该做的事说清 -->
        <label v-if="sslModal.method === 'dns-01' && dnsCreds.some(c => c.usable)" class="blk">DNS 提供商
          <select v-model="sslModal.dnsProvider">
            <option value="">自动（唯一可用的一家）</option>
            <option v-for="c in dnsCreds.filter(x => x.usable)" :key="c.provider" :value="c.provider">
              {{ providerLabel(c.provider) }}{{ c.label ? `（${c.label}）` : '' }}
            </option>
          </select>
        </label>
        <label v-if="sslModal.method === 'http-01' || sslModal.method === 'dns-01'" class="blk">邮箱（ACME 注册）
          <input v-model="sslModal.email" type="email" placeholder="ops@example.com" autocomplete="email" />
        </label>
        <!-- dns-01 前置缺口：用户在这个弹窗里唯一的线索，必须可见 -->
        <p v-if="sslModal.method === 'dns-01' && !sslDnsGate.ok" class="dns-gate" role="status">
          <Icon name="alert" :size="14" class="ic" /><span>{{ sslDnsGate.reason }}</span>
        </p>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" @click="closeSslModal">取消</button>
            <button class="btn-primary"
              :disabled="busy || !sslModal.siteId
                || ((sslModal.method === 'http-01' || sslModal.method === 'dns-01') && !sslModal.email.trim())
                || (sslModal.method === 'dns-01' && !sslDnsGate.ok)"
              @click="execSsl">申请</button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 删除确认 -->
    <Teleport to="body">
    <div v-if="delCert" class="mask" @click.self="closeDelCert">
      <div ref="delBox" class="modal" role="dialog" aria-modal="true" aria-label="删除证书">
        <div class="modal-head">
          <h3 class="modal-title">删除证书</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeDelCert">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <p class="modal-lead">将删除证书「<b>{{ delCert.domain }}</b>」。删除后该域名 HTTPS 将不可用，直至重新申请。</p>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" @click="closeDelCert">取消</button>
            <!-- 危险主操作 → 实心 .btn-danger（此前 btn-primary danger 是第三套长相） -->
            <button class="btn-danger" :disabled="busy" @click="doDeleteCert">删除</button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>
  </div>
</template>

<style scoped>
.sweep { display: flex; align-items: center; gap: 6px; color: var(--c-text-dim); font-size: var(--fs-12-5); }
.ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 0; }

/* 表基础 + 列宽（独立一套，与站点表互不干扰） */
table.fixed { table-layout: fixed; width: 100%; }
.cert-dom { width: auto; }   /* 弹性列，吸收剩余 */
.cert-site { width: 130px; }
.cert-src { width: 96px; }
.cert-exp { width: 112px; }
.cert-left { width: 78px; }
.cert-auto { width: 112px; }
.cert-acts { width: 168px; }
/* 操作列两个「图标 + 文字」按钮（续期/删除）；≤1400 由全局 .tool-label 收字后
   2×29 + 6 间距 + 26 内边距 = 90，取 100 留余量。 */
@media (max-width: 1400px) {
  .cert-acts { width: 100px; }
}
/* 操作列下限（审计 U-窄屏）：auto 布局下 col 的 width 只是建议、会被压到按钮
   min-content（实测 64px 竖堆）；统一由公共 .col-actions 的 nowrap 与窄屏 min-width 兜底。 */

/* 按钮 / 文字色 / 区块标题 / 弹窗 / 骨架屏 一律复用 main.css 公共类，
   不再私有重定义（审计 V1：证书页自造按钮样式曾与全局漂移）。
   状态色 .ok/.warn/.bad 取公共工具类；.skeleton 取公共基础，仅补高度。 */
.radios { display: flex; flex-direction: column; gap: 8px; margin: 8px 0; }
.radios label { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border: 1px solid var(--c-border); border-radius: var(--radius-sm); cursor: pointer; font-size: var(--fs-13); }
.radios label.on { border-color: var(--c-primary); background: var(--c-active); }
/* dns-01 前置缺口提示（信息色=「还差一步」，与红底 .err-bar「做错了」区分）。
   不新造 --c-warn-soft：main.css 没这个变量，自造会绕开全站配色基线。 */
.dns-gate {
  display: flex; align-items: flex-start; gap: 7px;
  margin: 2px 0 10px; padding: 8px 10px; font-size: var(--fs-12); line-height: 1.55;
  border-radius: var(--radius-xs); color: var(--c-text);
  background: var(--c-info-soft); border: 1px solid var(--c-border);
}
.dns-gate .ic { flex: none; margin-top: 1px; color: var(--c-info); }
.skeleton.box { height: 160px; }
/* 根证书导入三步指引（从编辑站点弹窗并入帮助抽屉）：代码块与步骤标题 */
.ca-steps { display: flex; flex-direction: column; gap: 12px; }
.ca-step-h { font-weight: 600; font-size: var(--fs-13); margin-bottom: 4px; color: var(--c-primary); }
.ca-step p { margin: 0 0 6px; font-size: var(--fs-12-5); line-height: 1.65; }
.ca-code { margin: 6px 0; padding: 9px 11px; border-radius: var(--radius-xs); font-size: var(--fs-12);
  line-height: 1.6; overflow-x: auto; background: var(--c-bg); border: 1px solid var(--c-border); color: var(--c-text); }
</style>
