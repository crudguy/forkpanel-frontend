<!--
  站点防护表区块（从 WafView.vue 抽离）。

  只承担站点签的展示与本地表控：搜索 / 排序 / 分页 / 草稿输入 / 批量预演结果呈现；
  数据加载、草稿比对、逐站与批量应用、离开守卫与三个格内弹窗的状态都在
  `useWafSites.ts`，由父级 WafView 通过 props / emit 接线。
  模板与样式（列宽）随组件走，scoped 不会跨组件生效。
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { wafProfileLabel, type Site } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import HelpBtn from '@/components/HelpBtn.vue'
import Icon from '@/components/Icon.vue'
import MetricCard from '@/components/MetricCard.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import SortTh from '@/components/SortTh.vue'
import TablePager from '@/components/TablePager.vue'
import { matchFields } from '@/composables/listSearch'
import { useTableControls, type SortColumn } from '@/composables/useTableControls'
import { kindLabel, type Draft } from '@/composables/siteWaf'
import type { WafDryRun } from '@/composables/useWafSites'

const props = defineProps<{
  sites: Site[]
  drafts: Record<number, Draft>
  loading: boolean
  error: string
  canApply: boolean
  webSupported: boolean
  isCaddy: boolean
  busyId: number | null
  pending: Site[]
  stoppedPending: number
  batchBusy: boolean
  batchPreview: WafDryRun[]
  batchPreviewErr: string
  batchPreviewBusy: boolean
  focusSiteId: number | null
  helpOpen: boolean
  summaryCards: ReturnType<typeof import('@/composables/wafPresentation').wafSummaryCards>
  dirty: (s: Site) => boolean
}>()
const emit = defineEmits<{
  refresh: []
  help: []
  apply: [s: Site]
  'apply-all': []
  'preview-all': []
  'open-methods': [s: Site]
  'open-uri-rules': [s: Site]
  'open-idle': [s: Site]
}>()

/** 站点表本地检索：站点名 / 域名与「网站」页同口径，按草稿值排序与搜索互不干扰 */
const q = ref('')
const filteredSites = computed(() => props.sites.filter(s =>
  matchFields(q.value, [s.name, ...(s.domains ?? [])])))

// ── 表头排序 + 分页（项目规范：统一走共享 useTableControls）──
// 站点表比较的是**草稿值**（drafts[s.id]）而不是 site.*：表格里显示/可改的就是草稿，
// 按库内旧值排序会出现「看着开启、却排在关闭组里」。档位/限速同理。
const siteWafSortCols: SortColumn<Site>[] = [
  { key: 'name', dir: 'asc', compare: (a, b) => a.name.localeCompare(b.name) },
  { key: 'dom', dir: 'asc', compare: (a, b) => a.domains.join(', ').localeCompare(b.domains.join(', ')) },
  { key: 'kind', dir: 'asc', compare: (a, b) => kindLabel(a.kind).localeCompare(kindLabel(b.kind)) },
  { key: 'on', dir: 'asc', compare: (a, b) => Number(!!props.drafts[a.id]?.on) - Number(!!props.drafts[b.id]?.on) },
  { key: 'profile', dir: 'asc', compare: (a, b) => wafProfileLabel(props.drafts[a.id]?.profile ?? '').localeCompare(wafProfileLabel(props.drafts[b.id]?.profile ?? '')) },
  { key: 'rate', dir: 'desc', compare: (a, b) => (props.drafts[a.id]?.rate ?? 0) - (props.drafts[b.id]?.rate ?? 0) },
  { key: 'burst', dir: 'desc', compare: (a, b) => (props.drafts[a.id]?.burst ?? 0) - (props.drafts[b.id]?.burst ?? 0) },
  { key: 'conn', dir: 'desc', compare: (a, b) => (props.drafts[a.id]?.conn ?? 0) - (props.drafts[b.id]?.conn ?? 0) },
  { key: 'ip', dir: 'asc', compare: (a, b) => (props.drafts[a.id]?.ipAllow.trim() ? '1' : '0').localeCompare(props.drafts[b.id]?.ipAllow.trim() ? '1' : '0') },
]
const {
  size: siteSize, page: sitePage, pageCount: sitePageCount, pageRows: sitePageRows, total: siteTotal,
  sortDir: siteSortDir, toggleSort: toggleSiteSort, changeSize: changeSiteSize,
  gotoPage: gotoSitePage, isSorted: isSiteSorted,
} = useTableControls<Site>({
  rows: filteredSites, defaultSize: 100, defaultSort: { key: 'name', dir: 'asc' },
  columns: siteWafSortCols, persistKey: 'waf.sites',
})
/** 改搜索词回第一页 */
watch(q, () => { sitePage.value = 1 })

/** 逐站应用的门控提示：停用站点可保存规格，但不会下发到 Web 服务器。 */
function applyHint(s: Site): string {
  if (!props.canApply) return props.webSupported ? '无 site.manage 权限' : '当前环境未接入 Web 服务器'
  if (!s.enabled) return '站点已停用：改动会保存，启用站点后才下发'
  return ''
}
</script>

<template>
  <!-- 首屏必须先给骨架：请求还在飞就渲染「暂无…」会让"没有"和"没加载出来"长得一样 -->
  <div v-if="loading && !sites.length" class="skeleton box" />
  <EmptyState v-else-if="!sites.length && !error" title="暂无站点"
    hint="先在「网站」建站，再回来统一配置 WAF 与访问控制">
    <template #cta>
      <RouterLink class="btn-primary" to="/sites">去建站</RouterLink>
    </template>
  </EmptyState>

  <template v-else-if="sites.length">
    <!-- 总览指标：WAF 覆盖 / 档位 / 限速 / 访问控制，一屏看清全站防护态势 -->
    <div class="grid cols-4">
      <MetricCard v-for="c in summaryCards" :key="c.label" v-bind="c" />
    </div>

    <div class="card flush toolbar-card list-card">
      <div class="card-toolbar">
        <span class="count">
          <template v-if="q.trim()">找到 {{ filteredSites.length }} / 共 {{ sites.length }} 个站点</template>
          <template v-else>共 {{ sites.length }} 个站点</template>
        </span>
        <span class="spacer" />
        <input v-model="q" class="filter" type="search" autocomplete="off" placeholder="搜索站点 / 域名…"
          aria-label="搜索 WAF 站点" />
        <button v-if="q" class="btn-ghost btn-sm" type="button" title="清空搜索" @click="q = ''">清空</button>
        <HelpBtn title="WAF 说明" aria-label="WAF 说明" :expanded="helpOpen" @click="emit('help')" />
        <!-- 停用站点的改动只入库不下发：如实计数，别让用户以为已经生效 -->
        <span v-if="stoppedPending" class="dim tiny"
          :title="`${stoppedPending} 个站点已停用：改动会保存，启用站点后才下发`">
          · {{ stoppedPending }} 项待启用后下发
        </span>
        <RefreshBtn :disabled="batchBusy" sm @click="emit('refresh')" />
        <!-- 预演与应用全部共用同一批 pending 和同一份 applyBody，避免预览/实做漂移 -->
        <button class="btn-ghost btn-sm" :disabled="!pending.length || batchBusy || batchPreviewBusy"
          :title="pending.length ? '只读展示将要改哪些配置，不落盘不写库' : '暂无待下发的改动'"
          @click="emit('preview-all')">
          {{ batchPreviewBusy ? '预演中…' : '预演影响' }}
        </button>
        <!-- 批量下发：改了多个站点时省去逐个点「应用」 -->
        <button class="btn-primary" :disabled="!pending.length || batchBusy" @click="emit('apply-all')"
          :title="pending.length ? `一次下发这 ${pending.length} 个站点的改动` : '暂无待下发的改动'">
          <Icon name="check" :size="15" /> 应用全部{{ pending.length ? `（${pending.length}）` : '' }}
        </button>
      </div>
      <div v-if="batchPreview.length || batchPreviewErr" class="waf-preview">
        <div class="waf-preview-head">变更预演 · 共 {{ batchPreview.length }} 站<span class="badge badge-warn">未做语法校验</span></div>
        <p v-if="batchPreviewErr" class="err-bar" role="alert">{{ batchPreviewErr }}</p>
        <div v-for="r in batchPreview" :key="r.name" class="waf-preview-row">
          <b class="mono">{{ r.name }}</b>
          <code>{{ r.target }}</code>
          <span class="badge" :class="r.actions.write_conf ? 'badge-primary' : ''">{{ r.actions.write_conf ? '将写配置' : '配置不动' }}</span>
          <span v-if="r.actions.reload_planned" class="badge badge-warn">计划 reload</span>
          <span v-if="r.actions.delete_stale.length" class="badge badge-danger">删旧配置</span>
          <span v-if="r.validated === true" class="badge badge-danger">预演不应声称已校验</span>
          <ul><li v-for="(w, i) in r.warnings" :key="i">{{ w }}</li></ul>
        </div>
      </div>
      <!-- 横滚只发生在表格上：卡片已改 overflow:hidden，否则窄屏横滚会把工具条一起带走 -->
      <div class="t-scroll">
      <table class="fixed" aria-label="站点 WAF 与访问控制配置" v-table-nav>
        <colgroup>
          <col class="w-wfname" /><col class="w-wfdom" /><col class="w-wfkind" /><col class="w-wfon" /><col class="w-wfprof" /><col class="w-wfrate" /><col class="w-wfburst" /><col class="w-wfconn" /><col class="w-wfip" /><col class="w-wfacts" />
        </colgroup>
        <thead>
          <tr>
            <SortTh label="站点" :active="isSiteSorted('name')" :dir="siteSortDir" @sort="toggleSiteSort('name')" />
            <SortTh label="域名" :active="isSiteSorted('dom')" :dir="siteSortDir" @sort="toggleSiteSort('dom')" />
            <SortTh class="col-opt" label="类型" :active="isSiteSorted('kind')" :dir="siteSortDir" @sort="toggleSiteSort('kind')" />
            <SortTh label="WAF" :active="isSiteSorted('on')" :dir="siteSortDir" @sort="toggleSiteSort('on')" />
            <SortTh label="档位" :active="isSiteSorted('profile')" :dir="siteSortDir" @sort="toggleSiteSort('profile')" />
            <SortTh label="CC 限速" hint="每 IP 每秒请求数上限；0 = 不限速。超限请求返回 429。与突发桶配合：突发桶允许短时瞬时超出该速率。"
              :active="isSiteSorted('rate')" :dir="siteSortDir" @sort="toggleSiteSort('rate')" />
            <SortTh class="col-opt" label="突发桶" :active="isSiteSorted('burst')" :dir="siteSortDir" @sort="toggleSiteSort('burst')" />
            <SortTh class="col-opt" label="连接数" :active="isSiteSorted('conn')" :dir="siteSortDir" @sort="toggleSiteSort('conn')" />
            <SortTh class="col-opt" label="访问控制" :active="isSiteSorted('ip')" :dir="siteSortDir" @sort="toggleSiteSort('ip')" />
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in sitePageRows" :key="s.id" :class="{ 'row-focus': focusSiteId === s.id }">
            <td class="ellipsis-col" :title="s.name">{{ s.name }}</td>
            <td class="mono dim ellipsis-col" :title="s.domains.join(', ')">{{ s.domains.join(', ') }}</td>
            <td class="col-opt kind-cell">{{ kindLabel(s.kind) }}</td>
            <td>
              <input type="checkbox" v-model="drafts[s.id].on" :aria-label="`${s.name} 启用 WAF`"
                :disabled="!canApply" :title="applyHint(s)" />
            </td>
            <td class="prof-cell">
              <div v-if="drafts[s.id].on" class="cell-inline">
                <select v-model="drafts[s.id].profile" :aria-label="`${s.name} 防护档位`"
                  :disabled="!canApply">
                  <option value="basic">基础</option>
                  <option value="strict">严格</option>
                </select>
                <!-- 观察模式标记：只读展示当前档位的生效方式（拦截 / 只记日志）。
                     不在这里改——切换观察模式要配合看威胁日志，入口在站点弹窗。 -->
                <span v-if="drafts[s.id].observe" class="badge badge-warn"
                  :title="`${s.name} 处于观察模式：命中只记入威胁日志，不返回 403`">观察</span>
                <!-- 方法白名单（050）：不另加列，与档位同行（基础档也可配），随「应用」一起下发 -->
                <button type="button" class="ur-link"
                  :aria-label="`${s.name} 方法白名单`" :disabled="!canApply"
                  :title="drafts[s.id].methodAllow.length ? `仅放行 ${drafts[s.id].methodAllow.join(' / ')}，其余方法返回 405` : '设置方法白名单（基础档未配置 = 不限制；严格档未配置 = 默认 7 方法）'"
                  @click="emit('open-methods', s)">
                  方法{{ drafts[s.id].methodAllow.length ? '' : ' +' }}
                </button>
              </div>
              <span v-else class="dim">—</span>
            </td>
            <td>
              <div v-if="drafts[s.id].on && !isCaddy" class="cell-inline">
                <input v-model.number="drafts[s.id].rate"
                  type="number" min="0" max="1000" class="num" :aria-label="`${s.name} CC 限速（每秒请求数）`"
                  :title="`每 IP 每秒请求上限；0 = 不限速。超限返回 429`"
                  :disabled="!canApply" />
                <!-- 按路径细粒度限速（048）：不另加列，与限速框同行，随「应用」一起下发 -->
                <button type="button" class="ur-link"
                  :aria-label="`${s.name} 按路径限速`" :disabled="!canApply"
                  :title="drafts[s.id].uriRules.length ? `已配 ${drafts[s.id].uriRules.length} 条路径限速规则` : '按 URI 路径单独设置限速'"
                  @click="emit('open-uri-rules', s)">
                  路径{{ drafts[s.id].uriRules.length ? '' : ' +' }}
                </button>
              </div>
              <span v-else-if="drafts[s.id].on && isCaddy" class="dim tiny" title="当前 Web 服务器不支持限速">不支持</span>
              <span v-else class="dim">—</span>
            </td>
            <td class="col-opt">
              <input v-if="drafts[s.id].on && !isCaddy" v-model.number="drafts[s.id].burst"
                type="number" min="0" max="10000" class="num" :aria-label="`${s.name} 突发桶`"
                :disabled="!canApply || !drafts[s.id].rate"
                :title="drafts[s.id].rate > 0 ? '0 = 自动计算' : '需先启用限速'" />
              <span v-else-if="drafts[s.id].on && isCaddy" class="dim">—</span>
              <span v-else class="dim">—</span>
            </td>
            <td class="col-opt">
              <div v-if="drafts[s.id].on && !isCaddy" class="cell-inline">
                <input v-model.number="drafts[s.id].conn"
                  type="number" min="0" max="10000" class="num" :aria-label="`${s.name} 并发连接数上限`"
                  :disabled="!canApply" title="每 IP 同时存活的连接数上限；0 = 不限（与限速正交）" />
                <!-- 空闲连接超时（049）：不另加列，与连接数框同行，随「应用」一起下发 -->
                <button type="button" class="ur-link"
                  :aria-label="`${s.name} 空闲连接超时`" :disabled="!canApply"
                  :title="drafts[s.id].connIdle ? `已设空闲连接超时 ${drafts[s.id].connIdle} 秒` : '设置空闲连接超时（秒，0 = 不覆盖；防慢速长连接占用 worker）'"
                  @click="emit('open-idle', s)">
                  超时{{ drafts[s.id].connIdle ? '' : ' +' }}
                </button>
              </div>
              <span v-else-if="drafts[s.id].on && isCaddy" class="dim">—</span>
              <span v-else class="dim">—</span>
            </td>
            <td class="col-opt ip-cell">
              <input class="ip" v-model="drafts[s.id].ipAllow" placeholder="白名单" spellcheck="false"
                :aria-label="`${s.name} IP 白名单`"
                :title="'IP 白名单（单 IP 或 CIDR，逗号/空格分隔）。非空即只放行名单内、其余拒绝'"
                :disabled="!canApply || !!drafts[s.id].ipDeny.trim()" />
              <input class="ip" v-model="drafts[s.id].ipDeny" placeholder="黑名单" spellcheck="false"
                :class="{ dim: !!drafts[s.id].ipAllow.trim() }"
                :aria-label="`${s.name} IP 黑名单`"
                :title="drafts[s.id].ipAllow.trim() ? '白名单优先：已启用白名单，黑名单被忽略' : 'IP 黑名单（单 IP 或 CIDR，逗号/空格分隔）'"
                :disabled="!canApply || !!drafts[s.id].ipAllow.trim()" />
            </td>
            <td class="col-actions">
              <button class="btn-primary" :disabled="!canApply || !dirty(s) || busyId === s.id || batchBusy"
                :title="applyHint(s) || (dirty(s) ? '' : '无改动')" @click="emit('apply', s)">
                {{ busyId === s.id ? '应用中…' : '应用' }}
              </button>
            </td>
          </tr>
          <tr v-if="!sitePageRows.length"><td colspan="9">
            <EmptyState :title="`没有匹配「${q.trim()}」的站点`"
              hint="换个关键词，或清空搜索查看全部站点。">
              <template #cta>
                <button class="btn-ghost" type="button" @click="q = ''">清空搜索</button>
              </template>
            </EmptyState>
          </td></tr>
        </tbody>
      </table>
      </div>
      <TablePager :total="siteTotal" :page="sitePage" :size="siteSize" :page-count="sitePageCount"
        @update:page="gotoSitePage" @update:size="changeSiteSize" />
    </div>
  </template>
</template>

<style scoped>
/* 仅保留布局级宽度；容器 / 按钮 / 文字色 / 区块标题 / 错误条 / 操作列一律复用 main.css 公共类 */
/* 数字输入随列宽伸缩：写死 92px 在收窄后的列（88px 含 26px 内边距）里会溢出被裁，
   而「列多窄框多宽」才是唯一自洽的口径。
   ⚠ 必须同时去掉原生微调箭头：Chromium 的 spinner 约占 17px，62px 的框里只剩
   21px 文本区——实测 1000 被显示成 100（末位静默丢失，看起来像填错了）。键盘 ↑↓ 仍可调。 */
input.num { width: 100%; }
input.num::-webkit-inner-spin-button,
input.num::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
/* 站点表：访问控制列两个 IP 输入并排。列宽在宽屏档会等比放大（见下），故两个输入
   按单元格内容宽对半分，而非写死 84px：宽屏不留一大截空白，中小屏也不会被裁。 */
.ip { width: calc((100% - 6px) / 2); }
.ip-cell { white-space: nowrap; }
.ip-cell > input + input { margin-left: 6px; }
/* 档位 / 限速 / 连接数三格的共同形态：控件 + 小入口（方法 / 路径 / 超时）同行。
   td 自身绝不能改成 display:flex（会失去 table-cell 身份，行高与弹性列一起塌，
   见 main.css 同条纪律），故由 td 内的 .cell-inline 承担 flex：小入口 flex:none
   保住字形、永不折行，输入框 / 下拉 flex:1 + min-width:0 吸收压缩——列被压窄时
   先窄数字框，而不是把小入口挤到第二行（那样整行会被撑高）。
   ⚠ 数值框左右内边距收到 5px：全局的 11px 是给弹窗表单的，在这种 40px 上下的
   窄格里会吃掉一半宽度，1000 只显示成 100。 */
.cell-inline { display: flex; align-items: center; gap: 4px; }
/* [type=number] 不是装饰：全局 `input:not([type=checkbox])...{padding:0 11px}` 同为
   (0,2,1)，靠"组件样式后注入"才赢；加上属性选择器把特异性抬到 (0,3,1)，别再赌注入顺序。 */
.cell-inline > input.num[type='number'] { flex: 1 1 auto; width: auto; min-width: 0; padding: 0 5px; }
.cell-inline > select { flex: 1 1 auto; width: auto; min-width: 0; }
.prof-cell { white-space: nowrap; }
/* 观察标记复用全局 badge-warn 药丸：不另造一套配色，跨页观感才一致。
   字号用 --fs-12（全站最小字号档，没有 --fs-11）；左右 padding 收到 4px（徽章宽
   32px），把余量让给同行的 select 与「方法」按钮。 */
.cell-inline > .badge { flex: none; font-size: var(--fs-12); padding: 0 4px; }
/* ?site=<name> 定位行：编辑弹窗跳过来时给出落点，避免在一长串站点里找 */
.row-focus > td { background: var(--c-primary-soft); }
.row-focus > td:first-child { box-shadow: inset 3px 0 0 var(--c-primary); }
.ip-cell .ip:disabled { opacity: .55; }
.ip-cell .ip.dim { opacity: .55; }
/* 站点表列宽（中小屏 <1440）：名称为唯一弹性列（吸收剩余）；其余按实测控件宽定宽——
   此前名称/类型用百分比（10%/7%），同 SitesView 注释所述会把弹性列挤成 0，统一改 px。 */
col.w-wfname { width: auto; }
/* 固定列总和按「控件实宽 + 单元格内边距 26px」定，务必留够余量给唯一的
   弹性列（站点名）：此前总和 1044px > 1280 视口容器 1000px，弹性列被压成 0，
   站点名整列不可见。现总和 898px，1280 下站点名可拿 ~100px。
   宽度分配口径（2026-12 第二次调宽）：档位 / 限速 / 连接数三列改为「控件 + 小入口
   同行」，比原来各宽 27~37px（see .cell-inline）；这笔钱从域名与访问控制里挪——
   两者都是可截断、带 title 的只读/输入列，而把入口挤到第二行会撑高**每一行**。
   ⚠ 类型列 52px 不能再压：默认 th/td 左右 padding 各 13px ⇒ 内容区仅 26px，
      而「反代 / 静态」两字在 13.5px 下宽 27px，差 1px 就折成竖排两行、整行行高
      41→64；已给类型单元格 .kind-cell 收窄左右 padding 到 10px（内容区 32px）+ nowrap，
      列宽不变、不引入横滚。宽屏档 56px 同理受益。
   ⚠ 限速列 109px 是真机量出来的下限：未配置时按钮文案「路径 +」占 35px，数字框
   只剩 43px（内边距 5px + 边框）才刚好完整显示 1000；再窄就退回 3 位。
   ⚠ 再加列/加宽前先按此口径重算：1280 视口容器 1000px 是硬上限。 */
col.w-wfdom { width: 98px; }
col.w-wfkind { width: 52px; }
/* 类型列「静态 / 反代」两字 27px：默认 td 左右 padding 13px 使 52px 列内容区仅 26px
   而折成竖排两行；收窄到 10px（内容区 32px）+ nowrap 兜底，列宽不变、零横滚。 */
td.kind-cell { padding-left: 10px; padding-right: 10px; white-space: nowrap; }
col.w-wfon { width: 50px; }
col.w-wfprof { width: 154px; }
col.w-wfrate { width: 109px; }
col.w-wfburst { width: 74px; }
col.w-wfconn { width: 107px; }
col.w-wfip { width: 170px; }
col.w-wfacts { width: 84px; }
/* ── 宽屏列宽（>=1440）：站点表 9 列按「内容 / 控件实宽」给定宽 ──
   table-layout:fixed 下 Chrome 会把容器余量按这些宽度**等比**分给每一列
   （实测 1920 视口表宽 1640：站点表 1640/1146=1.43 倍）。
   不再像旧版那样把余量全塞给唯一的弹性列（站点名 758px），域名反被 160px 截断。
   宽度口径：档位 / 限速 / 连接数三列含格内小入口（方法 / 路径 / 超时），
   比只有控件时各宽 18~38px；访问控制仍占 250px（两个 IP 输入各 ~160px），
   域名收窄到 120px（只读 + title）。
   ⚠ 断点与列宽绑定（不是通用视口档位）：站点表总和 1146px <= 1440 视口下
   实测容器 1160px，否则这一档就会横向滚动；<1440 沿用上面的「唯一弹性列」布局。 */
@media (min-width: 1440px) {
  col.w-wfname { width: 124px; }
  col.w-wfdom { width: 120px; }
  col.w-wfkind { width: 56px; }
  col.w-wfon { width: 52px; }
  col.w-wfprof { width: 156px; }
  col.w-wfrate { width: 112px; }
  col.w-wfburst { width: 80px; }
  col.w-wfconn { width: 112px; }
  col.w-wfip { width: 250px; }
  col.w-wfacts { width: 84px; }
}
/* 批量预演：只读影响面，放在工具条与表格之间；每行压缩成一条，不把表格推太远。 */
.waf-preview { margin: 0 14px 12px; padding: 10px 12px; border-radius: var(--radius-sm);
  border: 1px solid var(--c-border-strong); background: var(--c-surface-2); }
.waf-preview-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px;
  font-size: var(--fs-13); font-weight: 600; }
.waf-preview-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 6px 0; border-top: 1px dashed var(--c-border); font-size: var(--fs-12); }
.waf-preview-row code { overflow-wrap: anywhere; color: var(--c-text-dim); }
.waf-preview-row ul { flex: 1 1 100%; margin: 2px 0 0; padding-left: 18px; color: var(--c-text-dim); }
/* 三个格内小入口（方法 / 路径 / 超时）：与所在格的控件同行，见上方 .cell-inline。
   不新增列——列数已定死 10 列，再加一列必然撑破 1280 下的定宽。
   已配置时只显示名称，条数 / 秒数走 title：这三列只有 100~150px，挂上数字会把
   同行的输入框挤到只剩两三个字符，得不偿失。 */
.ur-link { flex: none; margin: 0; padding: 0; border: 0; background: none;
  color: var(--c-primary); font-size: var(--fs-12); cursor: pointer; white-space: nowrap; }
.ur-link:hover { text-decoration: underline; }
.ur-link:disabled { opacity: .5; cursor: default; text-decoration: none; }
</style>
