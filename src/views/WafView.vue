<script setup lang="ts">
/**
 * WAF 控制台（统一管理入口）。
 *
 * 站点 WAF 本来就是 nginx/caddy 配置的一部分——与站点配置**同一次 apply** 下发，
 * 真正的配置项入口也在「网站 → 编辑站点」弹窗里。本页把各站的 WAF 状态与
 * **IP 访问控制**收到一屏：顶部总览 + 逐站就地编辑 + 应用；下方再有**策略模板**区，
 * 把一套 WAF + 访问控制预设存成可复用单元，批量套用到站点。
 *
 * 与后端严格对齐的语义（与 SitesView 一致，勿改）：
 * - `waf` 缺省 = 保留库中现值（不是关闭）→ 本页**总是显式下发** `waf` 段；
 * - `rate_per_sec: 0` = 不限速；`burst` 仅在限速时才有意义（不限速却带 burst
 *   会被后端 400 —— 那属于"配了但没生效"的静默失败，后端刻意拒绝）；
 * - `ip_allow` / `ip_deny`：逗号/空格分隔的 IPv4 或 CIDR；**白名单非空即白名单
 *   模式**（只放行名单内、其余拒绝），此时黑名单被忽略——UI 对二者互斥置灰；
 * - **caddy 后端不支持限速**（标准 caddy 无 rate_limit 指令，渲染时刻意忽略）；
 *   （IP 访问控制在 nginx 与 caddy 双端均已实装，不受此后端限制。）
 *
 * 策略模板（026）：模板 CRUD 走后端 `/api/v1/waf/templates`；**套用不做成后端端点**，
 * 由本页读取模板后经既有 `POST /sites/apply` 逐站编排（不在前端重复站点部署管线）。
 * ⚠ TplReq 的 PATCH 是**全量替换**（缺省=默认、非保留），故模板表单每次都送全字段。
 *
 * 文件划分（按职责拆分，路由/契约/权限判定不变）：
 * - `composables/useWafSites.ts`：站点签状态、草稿、应用/预演与三个格内弹窗；
 * - `components/WafSiteTable.vue`：站点表工具栏、总览卡、表格与分页；
 * - `composables/useWafTemplates.ts` / `useWafEvents.ts` / `useWafAlert.ts`：另两签；
 * - 本文件只做页签编排、模板/日志接线与本页浮层。
 */
import { onMounted, ref } from 'vue'
import { type WafTemplate, wafProfileLabel } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import WafSiteTable from '@/components/WafSiteTable.vue'
import WafMethodDialog from '@/components/WafMethodDialog.vue'
import WafTemplateDetailFields from '@/components/WafTemplateDetailFields.vue'
import WafEventTable from '@/components/WafEventTable.vue'
import HelpDrawer from '@/components/HelpDrawer.vue'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import SortTh from '@/components/SortTh.vue'
import TablePager from '@/components/TablePager.vue'
import TabBar from '@/components/TabBar.vue'
import { PAGE_SIZE_ALL, useTableControls, type SortColumn } from '@/composables/useTableControls'
import { ALL_PAGES_MAX_ROWS } from '@/composables/fetchAllPages'
import { showIps } from '@/composables/siteWaf'
import { useWafSites } from '@/composables/useWafSites'
import { useWafEvents } from '@/composables/useWafEvents'
import { useWafAlert } from '@/composables/useWafAlert'
import { useWafTemplates } from '@/composables/useWafTemplates'

// 页签：站点防护是日常配置入口（默认签）；模板与日志是低频巡检，独立成签后不再
// 夹在长表之间。v-show 保状态：未应用的站点草稿、模板表单、日志筛选切回都还在。
type WafTab = 'sites' | 'templates' | 'events'
const tab = ref<WafTab>('sites')
const WAF_TABS: { value: WafTab; label: string; icon: string }[] = [
  { value: 'sites', label: '站点防护', icon: 'shield' },
  { value: 'templates', label: '策略模板', icon: 'list' },
  { value: 'events', label: '日志与告警', icon: 'bell' },
]
function setTab(v: string) { tab.value = v as WafTab }

const {
  sites, templates, drafts, error, loading, busyId, focusSiteId,
  canManage, webSupported, canApply, isCaddy, getDirtyCount, isLeaveBlock,
  load, dirty, assertFresh, summaryCards,
  applyWaf, pending, stoppedPending, batchBusy,
  batchPreview, batchPreviewErr, batchPreviewBusy, previewAll, applyAll,
  urRows, urError, urName, urOpen, openUriRules, closeUriRules, addUriRow, delUriRow, saveUriRules,
  idleSec, idleError, idleName, idleOpen, openIdle, closeIdle, saveIdle,
  mName, mSelected, mOpen, openMethods, closeMethods, saveMethods,
} = useWafSites({ setTab })

/** 暴露给行为测试：验证「改草稿 → 置位 / load → 复位 / 干净时不挡」的守卫语义。 */
defineExpose({ getDirtyCount, isLeaveBlock })

/** 帮助抽屉（A6）：页面头部「?」打开，承载 WAF 完整约束说明 */
const helpOpen = ref(false)

// 模板表：名称/档位/限速/突发/IP 白/IP 黑
const tplSortCols: SortColumn<WafTemplate>[] = [
  { key: 'name', dir: 'asc', compare: (a, b) => a.name.localeCompare(b.name) },
  { key: 'profile', dir: 'asc', compare: (a, b) => wafProfileLabel(a.waf_profile).localeCompare(wafProfileLabel(b.waf_profile)) },
  { key: 'rate', dir: 'desc', compare: (a, b) => (a.rate_per_sec ?? 0) - (b.rate_per_sec ?? 0) },
  { key: 'burst', dir: 'desc', compare: (a, b) => (a.burst ?? 0) - (b.burst ?? 0) },
  { key: 'conn', dir: 'desc', compare: (a, b) => (a.conn_max ?? 0) - (b.conn_max ?? 0) },
  { key: 'ipa', dir: 'asc', compare: (a, b) => showIps(a.ip_allow ?? []).localeCompare(showIps(b.ip_allow ?? [])) },
  { key: 'ipd', dir: 'asc', compare: (a, b) => (a.ip_deny ?? []).join(', ').localeCompare((b.ip_deny ?? []).join(', ')) },
]
const {
  size: tplSize, page: tplPage, pageCount: tplPageCount, pageRows: tplPageRows, total: tplTotal,
  sortDir: tplSortDir, toggleSort: toggleTplSort, changeSize: changeTplSize,
  gotoPage: gotoTplPage, isSorted: isTplSorted,
} = useTableControls<WafTemplate>({
  rows: templates, defaultSize: 100, defaultSort: { key: 'name', dir: 'asc' },
  columns: tplSortCols, persistKey: 'waf.templates',
})

// ─────────────────────────── 策略模板（026） ───────────────────────────
// 模板 CRUD / 套用的表单、弹窗与提交动作都在 useWafTemplates；
// 视图只保留模板与这一处接线：assertFresh / reload 由 useWafSites 注入（与逐站应用共用）。
const {
  tplModalOpen, editingTplId, tplForm, tplSaving, tplError, tplNameErr, tplBox,
  closeTpl, openCreateTpl, openEditTpl, saveTpl,
  delTpl, doDelTpl,
  applyTpl, applyPicks, applyBusy, applyBox, closeApply, applyHasDisabled,
  openApplyTpl, togglePick, doApplyTpl,
} = useWafTemplates({ sites, canApply, error, assertFresh, reload: load })

// ─────────────────────────── 威胁日志 / 拦截事件（027） ───────────────────────────
const {
  events, filters: evtFilters, loading: evtLoading, error: evtError,
  hasMore: evtHasMore, allTruncated: evtAllTruncated, size: evtSize, page: evtPage,
  threatLogTip, sitesWithoutLog, loadEvents, changeSize: changeEvtSize, gotoPage: gotoEvtPage,
} = useWafEvents(sites)
const {
  cfg: alertCfg, loading: alertLoading, saving: alertSaving,
  error: alertError, loadAlert, saveAlert,
} = useWafAlert()

onMounted(() => { void load(); void loadEvents(); void loadAlert() })
</script>

<template>
  <div class="view list-fill">
    <p v-if="error" class="err-bar" role="alert">
      <Icon name="alert" :size="15" class="ic" /><span>{{ error }}</span>
      <button class="btn-ghost btn-sm err-retry" type="button" @click="load()">重试</button>
    </p>

    <div class="tabs-row"><TabBar :tabs="WAF_TABS" :model-value="tab" @change="setTab" /></div>

    <div class="tab-pane" v-show="tab === 'sites'">
      <WafSiteTable :sites="sites" :drafts="drafts" :loading="loading" :error="error"
        :can-apply="canApply" :web-supported="webSupported" :is-caddy="isCaddy"
        :busy-id="busyId" :pending="pending" :stopped-pending="stoppedPending"
        :batch-busy="batchBusy" :batch-preview="batchPreview" :batch-preview-err="batchPreviewErr"
        :batch-preview-busy="batchPreviewBusy" :focus-site-id="focusSiteId"
        :help-open="helpOpen" :summary-cards="summaryCards" :dirty="dirty"
        @refresh="load()" @help="helpOpen = true" @apply="applyWaf" @apply-all="applyAll"
        @preview-all="previewAll" @open-methods="openMethods" @open-uri-rules="openUriRules"
        @open-idle="openIdle" />
      </div><!-- /站点防护签 -->

      <div class="tab-pane" v-show="tab === 'templates'">
    <!-- 策略模板（026）：与站点解耦的 WAF+访问控制预设，可套用到站点。
         与 Sites/Apps 同构：有模板才渲染工具栏卡；无模板走视图级空态（#cta 提供新建入口） -->
    <div v-if="templates.length" class="card flush toolbar-card list-card">
      <div class="card-toolbar">
        <Icon name="list" :size="15" class="sec-ico" />
        <span class="sec-title">策略模板</span>
        <span class="count">共 {{ templates.length }} 个</span>
        <span class="spacer" />
        <RefreshBtn :disabled="loading" sm @click="load()" />
        <button v-if="canManage" class="btn-primary" @click="openCreateTpl">
          <Icon name="plus" :size="14" /> 新建模板
        </button>
      </div>
      <div class="t-scroll">
        <table class="fixed" aria-label="WAF 策略模板" v-table-nav>
          <colgroup>
            <col class="w-tname" /><col class="w-tprof" /><col class="w-trate" /><col class="w-tburst" /><col class="w-tconn" /><col class="w-tipa" /><col class="w-tipd" /><col class="w-tacts" />
          </colgroup>
          <thead>
            <tr>
              <SortTh label="名称" :active="isTplSorted('name')" :dir="tplSortDir" @sort="toggleTplSort('name')" />
              <SortTh label="档位" :active="isTplSorted('profile')" :dir="tplSortDir" @sort="toggleTplSort('profile')" />
              <SortTh label="CC 限速" :active="isTplSorted('rate')" :dir="tplSortDir" @sort="toggleTplSort('rate')" />
              <SortTh class="col-opt" label="突发桶" :active="isTplSorted('burst')" :dir="tplSortDir" @sort="toggleTplSort('burst')" />
              <SortTh class="col-opt" label="连接数" :active="isTplSorted('conn')" :dir="tplSortDir" @sort="toggleTplSort('conn')" />
              <SortTh class="col-opt" label="IP 白" :active="isTplSorted('ipa')" :dir="tplSortDir" @sort="toggleTplSort('ipa')" />
              <SortTh class="col-opt" label="IP 黑" :active="isTplSorted('ipd')" :dir="tplSortDir" @sort="toggleTplSort('ipd')" />
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="t in tplPageRows" :key="t.id">
              <td class="ellipsis-col" :title="`${t.name}${(t.method_allow ?? []).length ? `｜方法 ${(t.method_allow ?? []).length} 项` : ''}${(t.uri_rate_rules ?? []).length ? `｜路径 ${(t.uri_rate_rules ?? []).length} 条` : ''}${t.conn_idle_timeout ? `｜超时 ${t.conn_idle_timeout}s` : ''}`">{{ t.name }}</td>
              <td>{{ wafProfileLabel(t.waf_profile) }}</td>
              <td class="num">{{ t.rate_per_sec || '不限速' }}</td>
              <td class="num col-opt">{{ t.rate_per_sec ? (t.burst || '自动') : '—' }}</td>
              <td class="num col-opt">{{ t.conn_max ? t.conn_max : '—' }}</td>
              <td class="mono dim ellipsis-col col-opt" :title="showIps(t.ip_allow ?? [])">
                {{ (t.ip_allow ?? []).length ? showIps(t.ip_allow ?? []) : '—' }}
              </td>
              <td class="mono dim ellipsis-col col-opt" :title="(t.ip_deny ?? []).join(', ')">
                {{ (t.ip_deny ?? []).length ? (t.ip_deny ?? []).join(', ') : '—' }}
              </td>
              <td class="col-actions">
                <!-- 宽屏「图标 + 文字」，≤1400 由 main.css 的 .tool-label 统一收成纯图标；
                     收字后 aria-label 是唯一可访问名称。 -->
                <button class="btn-ghost btn-sm" :disabled="!canApply || !sites.length" :title="canApply ? '套用到站点' : '无 site.manage 权限或 Web 服务器不可用'" aria-label="套用到站点" @click="openApplyTpl(t)"><Icon name="check" :size="13" /><span class="tool-label">套用</span></button>
                <button v-if="canManage" class="btn-ghost btn-sm" aria-label="编辑" @click="openEditTpl(t)"><Icon name="edit" :size="13" /><span class="tool-label">编辑</span></button>
                <button v-if="canManage" class="btn-ghost btn-sm danger" aria-label="删除" @click="delTpl = t"><Icon name="trash" :size="13" /><span class="tool-label">删除</span></button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <TablePager :total="tplTotal" :page="tplPage" :size="tplSize" :page-count="tplPageCount"
        @update:page="gotoTplPage" @update:size="changeTplSize" />
    </div>
    <EmptyState v-else title="暂无策略模板"
      hint="把一套 WAF + 访问控制设成模板，便于批量套用到多个站点">
      <template v-if="canManage" #cta>
        <button class="btn-primary" @click="openCreateTpl"><Icon name="plus" :size="14" /> 新建模板</button>
      </template>
    </EmptyState>
      </div><!-- /策略模板签 -->

      <div class="tab-pane" v-show="tab === 'events'">
    <!-- 威胁日志 / 拦截事件（027）：后台每分钟采集开日志站点的 403/405/429 -->
    <div class="card flush toolbar-card list-card">
      <div class="card-toolbar">
        <Icon name="shield" :size="15" class="sec-ico" />
        <span class="sec-title">威胁日志</span>
        <HintTip wide label="威胁日志说明" :text="threatLogTip">
          <p>仅采集<b>开了独立 access log</b>的站点{{ sitesWithoutLog ? `（当前 ${sitesWithoutLog} 个站点未开，不会出现在此）` : '' }}。要开启某站日志，到「网站 → 编辑站点」打开独立日志。</p>
        </HintTip>
        <span class="count">{{ evtSize === PAGE_SIZE_ALL ? `共 ${events.length} 条` : `本页 ${events.length} 条` }}</span>
        <span class="spacer" />
        <RefreshBtn :disabled="evtLoading" sm @click="loadEvents()" />
      </div>
      <div class="evt-filters">
        <select v-model="evtFilters.site" :disabled="evtLoading" aria-label="按站点筛选">
          <option value="">全部站点</option>
          <option v-for="s in sites" :key="s.id" :value="s.name">{{ s.name }}</option>
        </select>
        <select v-model="evtFilters.status" :disabled="evtLoading" aria-label="按状态码筛选">
          <option value="">全部状态</option>
          <option value="403">403 拦截</option>
          <option value="405">405 方法拒绝</option>
          <option value="429">429 限速</option>
        </select>
        <button class="btn-ghost btn-sm" :disabled="evtLoading" @click="loadEvents()">筛选</button>
      </div>
      <p v-if="evtAllTruncated" class="hint-note is-warn" role="status">
        <Icon name="info" :size="14" class="ic" />
        <span>事件较多，「全部」单次最多加载 {{ ALL_PAGES_MAX_ROWS }} 条（当前 {{ events.length }} 条）；可按站点或状态缩小筛选范围。</span>
      </p>
      <p v-if="evtError" class="err-bar" role="alert"><Icon name="alert" :size="15" class="ic" /><span>{{ evtError }}</span></p>
      <!-- 事件表与「日志中心 → WAF 日志」共用一份模板与列宽（WafEventTable），
           两页各写一份时列宽已经漂移；口径（状态 / 规则翻译）也在组件内单一来源。 -->
      <WafEventTable :events="events" :loading="evtLoading" :error="evtError"
        label="拦截事件" empty-title="暂无拦截事件"
        empty-hint="开启站点的独立 access log 后，被拦截的请求（403/405/429）会在这里出现" />
      <!-- 事件流无总数：TablePager 走 total=null 分支，只说「第 X 页」；「全部」按 500/批拉取 -->
      <TablePager :total="null" :page="evtPage" :size="evtSize" :has-next="evtHasMore"
        @update:page="gotoEvtPage" @update:size="changeEvtSize" />
    </div>

    <!-- 拦截告警配置（028）：命中达阈值推站内通知 -->
    <div class="card flush toolbar-card">
      <div class="card-toolbar">
        <Icon name="bell" :size="15" class="sec-ico" />
        <span class="sec-title">拦截告警</span>
        <HintTip wide label="拦截告警说明"
          text="近「时间窗」内单站拦截数超过「阈值」即推送一条站内通知（在顶栏铃铛 / 通知中心查看）；同站每窗至多一条，不刷屏。仅采集开了独立 access log 的站点。">
          <p>近「时间窗」内单站拦截数超过「阈值」即推送一条站内通知（在顶栏铃铛 / 通知中心查看）；同站每窗至多一条，不刷屏。仅采集开了独立 access log 的站点。</p>
        </HintTip>
        <span class="spacer" />
        <RefreshBtn :disabled="alertLoading" sm @click="loadAlert" />
      </div>
      <div class="alert-cfg">
        <p v-if="alertError" class="err-bar" role="alert"><Icon name="alert" :size="15" class="ic" /><span>{{ alertError }}</span></p>
        <label class="al-row"><input type="checkbox" v-model="alertCfg.enabled" :disabled="alertSaving" /> <span>启用拦截告警</span></label>
        <div class="al-fields">
          <label class="blk">阈值（近窗内拦截次数）<input v-model.number="alertCfg.threshold" type="number" min="1" max="100000" :disabled="alertSaving || !alertCfg.enabled" /></label>
          <label class="blk">时间窗（分钟）<input v-model.number="alertCfg.window_min" type="number" min="1" max="1440" :disabled="alertSaving || !alertCfg.enabled" /></label>
          <button class="btn-primary" :disabled="alertSaving" @click="saveAlert">{{ alertSaving ? '保存中…' : '保存' }}</button>
        </div>
      </div>
    </div>

      </div><!-- /日志与告警签 -->

    <!-- 完整说明收进帮助抽屉（A6）；「?」在站点列表卡顶栏。浮层放链尾。 -->
    <HelpDrawer :open="helpOpen" title="WAF 说明" @close="helpOpen = false">
      <p>本页集中设置各站点的访问防护和访问控制，改完点「应用」即可生效；也可把常用配置存成<b>策略模板</b>批量套用。</p>
      <h4>防护档位</h4>
      <ul>
        <li><b>基础档</b>：拦截 SQL 注入、XSS、路径穿越、敏感文件探测、恶意 UA。</li>
        <li><b>严格档</b>：在基础档之上拦截空 UA 和非白名单方法，<b>误杀率更高</b>，不建议作为默认。</li>
      </ul>
      <h4>观察模式</h4>
      <p>档位旁的<b>观察</b>标记表示该站处于观察模式：命中 WAF 规则时<b>只记入威胁日志、不拦截</b>（不返回 403 / 405），用于上线新档位前先观察几天、确认不误杀正常访问。观察期间 <b>CC 限速与并发连接上限仍然生效</b>，敏感文件（<code>.env</code> / <code>*.sql</code> / <code>.git</code> 等）也照旧拒绝。开关在「网站 → 编辑站点」的 WAF 段。</p>
      <h4>方法白名单</h4>
      <p>档位格内、档位下拉右侧的<b>「方法」</b>按钮可限定该站只放行哪些 HTTP 方法（GET / HEAD / POST / PUT / DELETE / PATCH / OPTIONS），其余方法返回 405。<b>基础档也能配置</b>，不必为了收紧方法切到误杀率更高的严格档。全不选表示清空：严格档回到默认的 7 种方法，基础档不限制方法。</p>
      <h4>访问频率限制</h4>
      <p>每秒请求数填 0 表示不限速；只有限速时突发量才有意义。超限请求返回 429。<code>/.well-known</code> 路径始终放行，避免影响证书自动续期。<b>部分站点暂不支持限速</b>，这类站点的限速项会置灰。</p>
      <h4>按路径限速</h4>
      <p>限速框右侧的<b>「路径」</b>按钮可为单个 URI 前缀单独设限速（如 <code>/api</code> 放 500/s、<code>/download</code> 压到 10/s），每条规则独立计数、与整站限速互不挤占。前缀匹配（<code>/api</code> 覆盖 <code>/api</code> 及其子路径），同一前缀只能有一条规则。仅 nginx 后端支持；caddy 后端传非空规则会被拒绝。</p>
      <h4>连接数与空闲超时</h4>
      <p>限速与连接数互不依赖：<b>不限速也能限制每 IP 同时存活的连接数</b>。连接数框右侧的<b>「超时」</b>按钮可设置空闲连接保留时长（0 = 不覆盖，沿用默认 75 秒；1~300 秒），用于回收响应完成后长期闲置的连接，防止慢速长连接占满处理配额。仅 nginx 后端支持；caddy 后端不支持站点级空闲超时。</p>
      <h4>访问控制（IP 白名单 / 黑名单）</h4>
      <ul>
        <li>填单个 IP 或网段（仅 IPv4），用逗号或空格分隔。</li>
        <li><b>白名单优先</b>：一旦填写白名单，就只放行名单内的地址，黑名单同时失效（界面对二者互斥置灰）。</li>
      </ul>
      <h4>策略模板</h4>
      <p>模板是一套 WAF 与访问控制预设（档位、CC 限速、突发桶、并发连接数、空闲连接超时、IP 白/黑名单、方法白名单、按路径限速）。「套用」会把所选站点改成模板的值并开启防护。模板可新建、编辑、删除；删除模板不影响已套用的站点。</p>
      <h4>停用站点</h4>
      <p><b>已停用的站点</b>也能在这里调整：改动会保存，但要等站点启用后才会生效。</p>
    </HelpDrawer>

    <!-- ── 以下浮层一律放链尾：不得插在 v-if / v-else 链中间，也不得嵌进别的浮层 v-if 块内 ── -->

    <!-- 模板 新建 / 编辑 -->
    <Teleport to="body">
    <div v-if="tplModalOpen" class="mask" @click.self="closeTpl">
      <div ref="tplBox" class="modal wide tpl-modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">{{ editingTplId == null ? '新建策略模板' : `编辑模板 ${tplForm.name}` }}</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeTpl">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <!-- 仅服务端 / 归属不到输入框的错误走整段条；字段校验见名称输入框下方。 -->
        <p v-if="tplError" class="err-bar form-msg" role="alert">
          <Icon name="alert" :size="15" class="ic" /><span>{{ tplError }}</span>
        </p>
        <label class="blk" :class="{ 'has-err': !!tplNameErr }">名称
          <input v-model="tplForm.name" placeholder="如：博客基础防护" :disabled="tplSaving" />
          <span v-if="tplNameErr" class="field-err" role="alert">{{ tplNameErr }}</span>
        </label>
        <label class="blk">防护档位
          <select v-model="tplForm.profile" :disabled="tplSaving">
            <option value="basic">基础（SQLi / XSS / 路径穿越 / 恶意 UA）</option>
            <option value="strict">严格（+ 空 UA、非白名单方法，误杀率更高）</option>
          </select>
        </label>
        <!-- 数值四列并排（含空闲超时），IP 名单两列（字段名/输入框排布见 .tpl-row） -->
        <div class="tpl-row r4">
          <label class="blk"><span class="blk-t">CC 限速（次/秒，0 = 不限速）</span>
            <input v-model.number="tplForm.rate" type="number" min="0" max="1000" :disabled="tplSaving" />
          </label>
          <label class="blk"><span class="blk-t">突发桶（0 = 自动计算）</span>
            <input v-model.number="tplForm.burst" type="number" min="0" max="10000"
              :disabled="tplSaving || !tplForm.rate" :title="tplForm.rate ? '' : '需先设限速'" />
          </label>
          <label class="blk"><span class="blk-t">并发连接数（0 = 不限）</span>
            <input v-model.number="tplForm.conn" type="number" min="0" max="10000" :disabled="tplSaving"
              title="每 IP 同时存活的连接数上限；与限速正交" />
          </label>
          <label class="blk"><span class="blk-t">空闲连接超时（秒，0 = 不覆盖）</span>
            <input v-model.number="tplForm.connIdle" type="number" min="0" max="300" :disabled="tplSaving"
              aria-label="空闲连接超时秒数"
              title="超过该时长无新请求的连接会被关闭；0 = 沿用默认 75s。与限速、并发连接数正交" />
          </label>
        </div>
        <!-- 细项（051）：方法白名单 / 路径限速 / IP 名单，与站点行同名设置同口径 -->
        <WafTemplateDetailFields :form="tplForm" :disabled="tplSaving" />
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" @click="closeTpl" :disabled="tplSaving">取消</button>
            <button class="btn-primary" :disabled="tplSaving || !tplForm.name.trim()" @click="saveTpl">
              {{ tplSaving ? '保存中…' : '保存' }}
            </button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 模板套用到站点 -->
    <Teleport to="body">
    <div v-if="applyTpl" class="mask" @click.self="closeApply">
      <div ref="applyBox" class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">套用模板「{{ applyTpl.name }}」
            <HintTip text="勾选要套用的站点（默认全选）：" label="套用站点说明" />
          </h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeApply">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <p class="modal-lead">
          将把所选站点的 WAF 与访问控制设为该模板的值：档位 <b>{{ wafProfileLabel(applyTpl.waf_profile) }}</b>、
          限速 <b>{{ applyTpl.rate_per_sec || '不限速' }}</b>、连接数 <b>{{ applyTpl.conn_max || '不限' }}</b>、
          路径限速 <b>{{ (applyTpl.uri_rate_rules ?? []).length }}</b> 条、方法白名单
          <b>{{ (applyTpl.method_allow ?? []).length || '按档位默认' }}</b>、空闲超时
          <b>{{ applyTpl.conn_idle_timeout || '不覆盖' }}</b>、IP 白 <b>{{ (applyTpl.ip_allow ?? []).length }}</b> 项 /
          黑 <b>{{ (applyTpl.ip_deny ?? []).length }}</b> 项。
        </p>
        <p v-if="isCaddy && (applyTpl.rate_per_sec || applyTpl.conn_max || applyTpl.conn_idle_timeout || (applyTpl.uri_rate_rules ?? []).length)" class="warn">当前为 caddy 后端：限速 / 连接数 / 路径限速 / 空闲超时不受支持——套用含这些项的模板会被拒绝或忽略。</p>
        <div class="pick-list">
          <label v-for="s in sites" :key="s.id" class="pick">
            <input type="checkbox" :checked="applyPicks.has(s.id)" @change="togglePick(s.id)" :disabled="applyBusy" />
            <span class="ellipsis">{{ s.name }}</span>
            <span v-if="!s.enabled" class="dim tiny" title="改动会保存，启用站点后才下发">（已停用）</span>
          </label>
        </div>
        <p v-if="applyHasDisabled" class="warn">勾选中含已停用站点：配置会保存，启用站点后才下发。</p>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" @click="closeApply" :disabled="applyBusy">取消</button>
            <button class="btn-primary" :disabled="!canApply || applyBusy || !applyPicks.size" @click="doApplyTpl">
              {{ applyBusy ? '套用中…' : `套用到 ${applyPicks.size} 个站点` }}
            </button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 删除模板确认（低危：仅移除预设，不影响已套用站点） -->
    <ConfirmDialog v-if="delTpl" :open="!!delTpl" danger title="删除策略模板"
      :detail="`将删除模板「${delTpl.name}」。已套用该模板的站点不受影响（其 WAF / 访问控制设置保留）。`"
      @confirm="doDelTpl" @cancel="delTpl = null" />

    <!-- 按 URI 路径的细粒度限速（048）：先存草稿，随站点「应用」一起下发 -->
    <Teleport to="body">
    <div v-if="urOpen" class="mask" @click.self="closeUriRules">
      <div class="modal wide" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">按路径限速 · {{ urName }}</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeUriRules">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <p class="modal-lead">
          为单个 URI 前缀单独设每秒请求上限，每条规则独立计数、与整站限速互不挤占。
          前缀匹配（<code>/api</code> 覆盖 <code>/api</code> 及其子路径），同一前缀只能有一条规则。
          此处仅改草稿，点「保存」后还需在站点行点「应用」才会下发。
        </p>
        <p v-if="urError" class="err-bar form-msg" role="alert">{{ urError }}</p>
        <div class="ur-head">
          <span>路径前缀</span><span>限速（次/秒，1~1000）</span><span>突发桶（0~10000）</span><span />
        </div>
        <div v-for="(r, i) in urRows" :key="i" class="ur-row">
          <input v-model="r.prefix" class="mono" placeholder="/api" spellcheck="false"
            :aria-label="`第 ${i + 1} 条路径前缀`" />
          <input v-model.number="r.rate_per_sec" type="number" min="1" max="1000"
            :aria-label="`第 ${i + 1} 条路径限速`" />
          <input v-model.number="r.burst" type="number" min="0" max="10000"
            :aria-label="`第 ${i + 1} 条路径突发桶`" title="0 = 无突发桶" />
          <button class="btn-ghost btn-sm danger" type="button" :aria-label="`删除第 ${i + 1} 条规则`" @click="delUriRow(i)">删</button>
        </div>
        <p v-if="!urRows.length" class="hint-note"><span>暂无路径规则；整站限速在表格的「CC 限速」列设置。</span></p>
        <button class="btn-ghost btn-sm ur-add" type="button" @click="addUriRow">
          <Icon name="plus" :size="14" /> 添加规则
        </button>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" @click="closeUriRules">取消</button>
            <button class="btn-primary" @click="saveUriRules">保存草稿</button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 空闲连接超时（049）：先存草稿，随站点「应用」一起下发 -->
    <Teleport to="body">
    <div v-if="idleOpen" class="mask" @click.self="closeIdle">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">空闲连接超时 · {{ idleName }}</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeIdle">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <p class="modal-lead">
          设置响应完成后空闲连接的保留秒数，回收长期闲置的连接、防止慢速长连接占用处理配额。
          0 表示不覆盖（沿用默认 75 秒），可填 1~300 秒；与限速、并发连接数互不依赖。
          此处仅改草稿，点「保存」后还需在站点行点「应用」才会下发。
        </p>
        <p v-if="idleError" class="err-bar form-msg" role="alert">{{ idleError }}</p>
        <label class="blk"><span class="blk-t">空闲连接超时（秒，0 = 不覆盖）</span>
          <input v-model.number="idleSec" type="number" min="0" max="300"
            class="num" aria-label="空闲连接超时秒数" />
        </label>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" @click="closeIdle">取消</button>
            <button class="btn-primary" @click="saveIdle">保存草稿</button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 方法白名单（050）：先存草稿，随站点「应用」一起下发（弹窗组件自管勾选与 Esc/焦点陷阱） -->
    <WafMethodDialog :open="mOpen" :site-name="mName" :selected="mSelected"
      @close="closeMethods" @save="saveMethods" />
  </div>
</template>

<style scoped>
/* 仅保留布局级宽度；容器 / 按钮 / 文字色 / 区块标题 / 错误条 / 操作列一律复用 main.css 公共类 */
/* ── 模板弹窗：数值四列并排（含空闲超时）；比公共宽版再宽一档以容纳方法白名单整行 ──
   名称与档位仍各占整行：档位的选项文案长，并排会被 select 截断成「基础（SQLi / XSS / ...」。
   ⚠ `.modal .blk { margin: 12px 0 }` 是**简写**，网格子项必须归零，否则与 gap 叠加成 26px。 */
.modal.wide.tpl-modal { width: min(820px, 94vw); }
.tpl-row { display: grid; gap: 12px 14px; margin: 12px 0; }
.tpl-row.r4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.tpl-row.r2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.tpl-row > .blk { margin: 0; display: flex; flex-direction: column; }
/* 同一行四个字段名长短不一（「CC 限速（次/秒，0 = 不限速）」 vs 「并发连接数（0 = 不限）」）：
   统一占两行高，输入框才会横向对齐。窄屏单列时不需要（见下方媒体查询）。 */
.tpl-row .blk-t { display: block; line-height: 20px; min-height: 40px; margin-bottom: 6px; }
/* 文案极端折行时输入框靠 auto 沉到字段块底部，同排仍对齐（auto 吃到的余量不为负）。
   ⚠ 必须压过 `.modal .blk input` 的 margin-top:6px（那条是 (0,2,1)）。 */
.tpl-row > .blk > input { margin-top: auto; }
@media (max-width: 560px) {
  .tpl-row.r4, .tpl-row.r2 { grid-template-columns: minmax(0, 1fr); }
  .tpl-row .blk-t { min-height: 0; }
  .tpl-row > .blk > input { margin-top: 6px; }
}
/* 套用弹窗的站点勾选列表 */
.pick-list { display: flex; flex-direction: column; gap: 6px; max-height: 240px; overflow-y: auto; margin: 4px 0 8px; }
.pick { display: flex; align-items: center; gap: 8px; font-size: var(--fs-13); }
.pick .ellipsis { flex: 1 1 auto; min-width: 0; } /* 公共 .ellipsis 只做省略三件套（不含 max-width:0），flex 行里直接可用；这里只需让它吃满剩余宽度 */
.is-dim { opacity: .55; }
/* 模板表列宽（中小屏 <1440）：名称为唯一弹性列；IP 列等宽；操作列容 3 个文字按钮。
   宽屏走下方媒体档的 7 条定宽，避免名称列独吞 898px。
   ⚠ 基础档必须排在 @media **之前**：scoped 编译后二者特异性相同、谁在后谁赢，
   基础档若写在媒体档之后会把宽屏定宽整组盖掉（实测 1920 仍退回 898px）。 */
col.w-tname { width: auto; }
col.w-tprof { width: 80px; }
col.w-trate { width: 96px; }
col.w-tburst { width: 90px; }
col.w-tconn { width: 84px; }
col.w-tipa { width: 112px; }
col.w-tipd { width: 112px; }
col.w-tacts { width: 230px; }
/* ≤1400 由全局 .tool-label 收字：3×29 + 2×6 + 26 = 125，取 130。
   ⚠ 必须排在基础档之后：同特异性下后者赢，且 >=1440 档在窄屏不生效。 */
@media (max-width: 1400px) {
  col.w-tacts { width: 130px; }
}
/* ── 宽屏列宽（>=1440）：模板表 7 列按「内容 / 控件实宽」等比放大 ── */
@media (min-width: 1440px) {
  /* 策略模板表同档 7 列全定宽：与站点表共用同一断点，两张表列宽密度一致。 */
  col.w-tname { width: 200px; }
  col.w-tprof { width: 90px; }
  col.w-trate { width: 110px; }
  col.w-tburst { width: 104px; }
  col.w-tconn { width: 94px; }
  col.w-tipa { width: 152px; }
  col.w-tipd { width: 152px; }
  col.w-tacts { width: 230px; }
}
/* 操作列下限（审计 U-窄屏）：已抽到公共 .col-actions（main.css），此处不再私有重抄 */
/* 拦截告警配置卡 */
.alert-cfg { padding: 0 14px 14px; }
.alert-cfg .err { margin: 4px 0 10px; }
.al-row { display: flex; align-items: center; gap: 8px; font-size: var(--fs-13); margin-bottom: 10px; }
.al-fields { display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap; }
.al-fields .blk { margin: 0; }
.al-fields input[type=number] { width: 130px; }
/* 威胁日志：筛选条宽度收敛（事件表本体与列宽见 components/WafEventTable.vue） */
.evt-filters { display: flex; gap: 8px; align-items: center; padding: 0 14px 10px; flex-wrap: wrap; }
/* 全局 input/select{width:100%} 会让两个下拉各撑满一整行、筛选按钮掉到第三行；
   按控件实宽给 flex-basis，让「两个下拉 + 筛选」同排（窄屏仍可收缩换行）。 */
.evt-filters select { flex: 0 1 180px; width: auto; }
/* 按路径限速弹窗的行网格（弹窗内用 4 列网格，末列放删除按钮） */
.ur-head, .ur-row { display: grid; grid-template-columns: 1.4fr 1fr 1fr 46px; gap: 8px; align-items: center; }
.ur-head { font-size: var(--fs-12); color: var(--c-text-dim); margin: 10px 0 6px; }
.ur-row { margin-bottom: 6px; }
.ur-add { margin-top: 8px; }
</style>
