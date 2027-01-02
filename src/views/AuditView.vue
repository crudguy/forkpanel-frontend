<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { api, errorText, type QueryParams } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { CAP, AUDIT_RESULT_KEYS, auditResultLabel, fmtDateTime, tsToDtInput, dtInputToTs, dayStartTs, timeMode } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import Icon from '@/components/Icon.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import TablePager from '@/components/TablePager.vue'
import { useAsync } from '@/composables/useAsync'
import { PAGE_SIZE_ALL } from '@/composables/useTableControls'
import { ALL_PAGES_MAX_ROWS, fetchAllPages } from '@/composables/fetchAllPages'

/**
 * 审计日志（操作日志）。
 *
 * 契约对齐：后端 `/api/v1/audit` 现返回分页对象 `{ items, page, page_size, total }`
 * （此前只支持 `limit` 一次性拉取，行数打满即被静默截断，容易误导合规判断）。
 * 筛选（actor/action/result/q/since/until）全部下推到服务端，前端只负责呈现当前页。
 */

const auth = useAuthStore()

/** 对应后端 `AuditEntry`（routes/audit.rs）。此前用 `any[]`，字段名拼错无从发现。 */
interface AuditEntry {
  id: number
  /** Unix 秒 */
  ts: number
  actor: string
  /** 来源 IP；后端 2026-10-03 起真实写入（此前恒为空串），进程重启前的记录仍为空 */
  actor_ip: string
  action: string
  target: string
  /** ok / changed / unchanged / queued / denied / error / fail */
  result: string
  /** JSON 字符串；后端多为 "{}"，用 prettyDetail 容错解析 */
  detail_json: string | null
}

interface AuditPage { items: AuditEntry[]; page: number; page_size: number; total: number }

/** 后端单页上限 100（routes/audit.rs MAX_PAGE_SIZE）：逐页取「全部」时的请求条数 */
const AUDIT_ALL_CHUNK = 100

const rows = ref<AuditEntry[]>([])
/** 选「全部」但筛选结果超过逐页拉取硬顶时置真（页面显示可见提示，不静默截断） */
const allTruncated = ref(false)
const { loading, error, run } = useAsync(true)
const onError = (e: unknown) => { error.value = errorText(e) }

// ── 筛选条件（空值不下传，等价于"不过滤"）──
const f = ref({ actor: '', action: '', result: '', q: '', since: '', until: '' })

/** 日期框只读化：拦掉所有会改值的键，但放行导航/无障碍键（Tab、Shift+Tab、Enter、Esc、
 *  以及 Ctrl/Meta/Alt 组合），否则键盘用户会被困在框里。方向键在 datetime-local 里会改值，需拦。
 *  抽成纯函数便于单测钉住放行集合；接线只有模板 @keydown 一处。 */
function shouldBlockDateKey(e: KeyboardEvent): boolean {
  if (e.key === 'Tab' || e.key === 'Enter' || e.key === 'Escape') return false
  if (e.ctrlKey || e.metaKey || e.altKey) return false
  return true
}
function onDateKeydown(e: KeyboardEvent) { if (shouldBlockDateKey(e)) e.preventDefault() }

/** 点框任意位置（含中文占位覆盖层、原生日历图标区）都弹出原生日期选择卡。
 *  showPicker 是浏览器标准 API，须在用户手势里调用；图标区点击浏览器本就会弹，
 *  再调一次是幂等的。不支持/无手势时抛错，吞掉即可——原生图标仍可照常弹。 */
function openDatePicker(e: MouseEvent) {
  try { (e.currentTarget as HTMLInputElement).showPicker?.() } catch { /* 浏览器不支持时退回原生图标 */ }
}

/** 动作候选（datalist 建议）：从已加载的真实记录里累积去重——比手写词表诚实，
 *  也不会随后端新增动作而过时（评估 C5：自由文本无法枚举） */
const knownActions = ref<string[]>([])

// ── 快捷时间区间（评估 C5）──：datetime-local 空值无法用 placeholder 说明，
// 看上去像坏掉的控件；一键填常用的三个区间，比手选两次日历快。
// 端点按**当前显示时区**取（dayStartTs / tsToDtInput）：切到 UTC 后表格按 UTC
// 呈现，输入框也必须按 UTC 填，否则两者差一个时区，筛出来的行对不上表里的时间。
function quickRange(kind: 'today' | '7d' | '30d') {
  const days = kind === 'today' ? 0 : kind === '7d' ? 7 : 30
  f.value.since = tsToDtInput(dayStartTs(days))
  f.value.until = tsToDtInput(Math.floor(Date.now() / 1000))
  applyFilters()
}
function clearTime() {
  f.value.since = ''; f.value.until = ''
  applyFilters()
}

// ── 分页 ──
const page = ref(1)
const pageSize = ref(20)
const total = ref(0)
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)))

// ── 详情展开：同一时刻只展开一行 ──
const expanded = ref<number | null>(null)

const canView = computed(() => auth.enabled(CAP.LOGS_READ, 'audit.view'))

let loadSeq = 0

/**
 * 组装筛选参数。**列表与导出共用**——两边各写一份必然漂移，用户会拿着
 * 导出的 CSV 与页面上的列表对不上，取证时这是最糟糕的一类不一致。
 */
function filterParams(): QueryParams {
  const since = dtInputToTs(f.value.since)
  const until = dtInputToTs(f.value.until)
  const params: QueryParams = {}
  if (f.value.actor.trim()) params.actor = f.value.actor.trim()
  if (f.value.action.trim()) params.action = f.value.action.trim()
  if (f.value.result) params.result = f.value.result
  if (f.value.q.trim()) params.q = f.value.q.trim()
  if (since != null) params.since = since
  if (until != null) params.until = until
  return params
}

/** 时间窗反了要拦下；返回错误文案，合法返回 null */
function timeWindowError(): string | null {
  const since = dtInputToTs(f.value.since)
  const until = dtInputToTs(f.value.until)
  return since != null && until != null && since > until
    ? '起始时间不能晚于截止时间'
    : null
}

async function load() {
  const seq = ++loadSeq
  await run(async () => {
    expanded.value = null
    // 客户端先拦一次（服务端也会校验，这里是即时反馈，省一次往返）
    const twErr = timeWindowError()
    if (twErr) { error.value = twErr; return }
    const fp = filterParams()
    if (pageSize.value === PAGE_SIZE_ALL) {
      // 服务端单页上限 100：逐页取到「全部」，触到硬顶即停并如实提示
      const res = await fetchAllPages<AuditEntry>({
        chunk: AUDIT_ALL_CHUNK,
        fetchPage: async (p) => {
          const r = await api.get<AuditPage>(API.audit(), {
            params: { page: p, page_size: AUDIT_ALL_CHUNK, ...fp },
          })
          return { items: r?.items ?? [], total: r?.total }
        },
      })
      if (seq !== loadSeq) return
      rows.value = res.rows
      total.value = res.total ?? res.rows.length
      allTruncated.value = res.truncated
      page.value = 1
    } else {
      const params: QueryParams = { page: page.value, page_size: pageSize.value, ...fp }
      const r = await api.get<AuditPage>(API.audit(), { params })
      if (seq !== loadSeq) return   // 已有更新的筛选/翻页在途，丢弃本次结果
      rows.value = r?.items ?? []
      total.value = r?.total ?? 0
      allTruncated.value = false
      // 筛选后总页数可能变小：越界则回退到最后一页
      if (page.value > totalPages.value) { page.value = totalPages.value; await load(); return }
    }
    // 动作候选：从真实记录累积（datalist 建议）
    if (rows.value.length) {
      knownActions.value = [...new Set([...knownActions.value, ...rows.value.map((x) => x.action)])].sort()
    }
  }, onError)
}

function applyFilters() { page.value = 1; load() }
function reset() {
  f.value = { actor: '', action: '', result: '', q: '', since: '', until: '' }
  page.value = 1; load()
}
function goto(p: number) {
  const n = Math.min(Math.max(1, p), totalPages.value)
  if (n !== page.value) { page.value = n; load() }
}
function changeSize(n: number) { pageSize.value = n; page.value = 1; load() }
function toggle(i: number) { expanded.value = expanded.value === i ? null : i }

function resClass(r: string) {
  if (r === 'ok' || r === 'changed') return 'b-ok'
  if (r === 'queued') return 'b-wait'
  if (r === 'denied' || r === 'error' || r === 'fail') return 'b-bad'
  return ''
}
function prettyDetail(s?: string | null): string {
  if (!s) return ''
  try { return JSON.stringify(JSON.parse(s), null, 2) } catch { return s }
}

// ── 导出 CSV ──
//
// 走 `api.download` 而不是 `window.open`：后者拿不到 4xx 响应体，
// 无权限/参数错误时会变成"点了没反应"，用户只能反复点击。
const exporting = ref(false)
async function exportCsv() {
  const twErr = timeWindowError()
  if (twErr) { error.value = twErr; return }
  exporting.value = true
  error.value = ''
  try {
    // 与服务端上限一致：导出不翻页，按当前筛选条件取全量（后端硬顶 5 万行）
    const blob = await api.download(API.auditExport(), { params: filterParams() })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    // 文件名由后端 Content-Disposition 决定时浏览器会用它；这里给个兜底名，
    // 因为 download 拿到的是 Blob，创建 a 标签必须自带 download 属性。
    // 日期取当前显示时区的「今天」：toISOString 恒按 UTC，东八区 00:00–08:00 导出会写成前一天
    a.download = `audit-${tsToDtInput(Math.floor(Date.now() / 1000)).slice(0, 10)}.csv`
    document.body.appendChild(a)
    a.click()
    a.remove()
    // 必须撤销：objectURL 不撤会一直占着这份 Blob 的内存直到页面卸载
    URL.revokeObjectURL(url)
  } catch (e) {
    error.value = errorText(e)
  } finally {
    exporting.value = false
  }
}

// ── 哈希链校验 ──
//
// 三种结果必须区分清楚，尤其 `not_chained`（有库但尚未上链）不能被说成"通过"：
// 那会让运维误以为历史记录也受保护。
type ChainState = { status: string; checked: number; unchained: number; broken_at_id: number | null; reason: string | null }
const chain = ref<ChainState | null>(null)
const verifying = ref(false)
async function verifyChain() {
  verifying.value = true
  error.value = ''
  try {
    chain.value = await api.get<ChainState>(API.auditVerify())
  } catch (e) {
    chain.value = null
    error.value = errorText(e)
  } finally {
    verifying.value = false
  }
}

/** 校验结论的展示口径（纯函数，便于测试） */
function chainLabel(c: ChainState): string {
  if (c.status === 'intact') {
    return c.unchained > 0
      ? `链完整（已校验 ${c.checked} 条；另有 ${c.unchained} 条为启用前历史，未上链）`
      : `链完整（已校验 ${c.checked} 条）`
  }
  if (c.status === 'broken') {
    return `发现篡改：id=${c.broken_at_id} — ${c.reason ?? ''}`
  }
  return '尚未上链（无带链值的记录）'
}
function chainClass(c: ChainState) {
  // 用全局 `.badge-*` 药丸类（彩色底），而不是 `.b-ok/.b-bad` 这类纯文字色工具类——
  // 后者配 `.badge` 只会得到灰底彩字，不是项目约定的状态徽章样式。
  if (c.status === 'intact') return 'badge-ok'
  if (c.status === 'broken') return 'badge-danger'
  return 'badge-warn'
}


// ── 受控裁剪 ──
// 只允许按「保留最近 N 天 / 最多 N 行」删最旧记录（与定时清理同一条受控通道），
// 不提供任意单条删除：审计是 append-only + 哈希链取证材料，删除只能经此入口。
const canManage = computed(() => auth.can('system.manage'))
const pruneOpen = ref(false)
const pruning = ref(false)
const pruneDays = ref(90)
const pruneMax = ref(50000)
const pruneMsg = ref('')

function openPrune() {
  pruneMsg.value = ''
  pruneOpen.value = true
}

async function doPrune() {
  if (pruning.value) return
  const days = Number(pruneDays.value)
  const max = Number(pruneMax.value)
  if (!Number.isFinite(days) || days < 1 || !Number.isFinite(max) || max < 1) {
    error.value = '保留天数与保留行数都必须 ≥ 1'
    return
  }
  pruning.value = true
  error.value = ''
  try {
    const r = await api.post<{ deleted: number; retention_days: number; max_rows: number }>(
      API.auditPrune(), { retention_days: Math.floor(days), max_rows: Math.floor(max) },
    )
    pruneOpen.value = false
    pruneMsg.value = `已清理 ${r?.deleted ?? 0} 条旧审计记录（保留最近 ${r?.retention_days ?? days} 天 / 最多 ${r?.max_rows ?? max} 行）`
    await load()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    pruning.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="list-fill">
    <EmptyState v-if="!canView" title="无审计查看权限" reason="需要 audit.view" />

    <template v-else>
      <!-- 筛选栏：条件全部下推服务端。时间列给显式「起始 / 截止」标签与快捷区间（评估 C5：
           datetime-local 空值呈现为「年/月/日 -:-」，看起来像坏掉的控件） -->
      <div class="card filters">
        <input v-model="f.actor" placeholder="操作人" @keyup.enter="applyFilters" />
        <input v-model="f.action" placeholder="动作（可下拉选）" list="audit-actions" @keyup.enter="applyFilters" />
        <datalist id="audit-actions">
          <option v-for="a in knownActions" :key="a" :value="a" />
        </datalist>
        <select v-model="f.result">
          <option value="">全部结果</option>
          <option v-for="r in AUDIT_RESULT_KEYS" :key="r" :value="r">{{ auditResultLabel(r) }}</option>
        </select>
        <input v-model="f.q" placeholder="关键词（目标 / 详情）" @keyup.enter="applyFilters" />
        <label class="dt">起始<span class="dt-tz" :class="{ 'dt-tz-hold': timeMode !== 'utc' }" aria-hidden="true">UTC</span><span class="dt-field">
          <input v-model="f.since" type="datetime-local" title="起始时间（留空 = 不限；点框选择）"
            @keydown="onDateKeydown" @click="openDatePicker" aria-label="起始时间，点框任意位置选择" />
          <span v-if="!f.since" class="dt-ph">年/月/日</span>
        </span></label>
        <label class="dt">截止<span class="dt-tz" :class="{ 'dt-tz-hold': timeMode !== 'utc' }" aria-hidden="true">UTC</span><span class="dt-field">
          <input v-model="f.until" type="datetime-local" title="截止时间（留空 = 不限；点框选择）"
            @keydown="onDateKeydown" @click="openDatePicker" aria-label="截止时间，点框任意位置选择" />
          <span v-if="!f.until" class="dt-ph">年/月/日</span>
        </span></label>
        <span class="quick">
          <button class="btn-ghost btn-sm" :disabled="loading" @click="quickRange('today')">今天</button>
          <button class="btn-ghost btn-sm" :disabled="loading" @click="quickRange('7d')">近 7 天</button>
          <button class="btn-ghost btn-sm" :disabled="loading" @click="quickRange('30d')">近 30 天</button>
          <button v-if="f.since || f.until" class="btn-ghost btn-sm" :disabled="loading" @click="clearTime">清除时间</button>
        </span>
        <button class="btn-primary btn-sm filter-submit" :disabled="loading" @click="applyFilters">筛选</button>
      </div>

      <p v-if="error" class="err" role="alert">{{ error }}</p>
      <p v-if="pruneMsg" class="hint-note" role="status">
        <Icon name="info" :size="14" class="ic" />
        <span>{{ pruneMsg }}</span>
      </p>
      <!-- 「全部」触顶提示：截断必须可见，不能显示得像已加载全量 -->
      <p v-if="allTruncated" class="hint-note is-warn" role="status">
        <Icon name="info" :size="14" class="ic" />
        <span>共 {{ total }} 条记录，「全部」单次最多加载 {{ ALL_PAGES_MAX_ROWS }} 条（当前 {{ rows.length }} 条）；可缩小筛选范围，或用「导出 CSV」获取完整记录。</span>
      </p>
      <div v-if="loading && !rows.length" class="skeleton box" />

      <template v-else>
        <!-- 动作收进卡片顶栏（同 ProcessesView 范式）：去掉只放「重置 / 刷新」的
             页面级 page-head 横条，工具条紧贴它操作的表；横滚交给内部 .t-scroll。 -->
        <div class="card flush toolbar-card list-card">
          <div class="card-toolbar">
            <!-- 校验结论贴在这里而非弹窗：它是"历史有没有被动过"的常驻结论，
                 弹窗关掉就没了，而这张表本身就是要被反复核对的材料 -->
            <span v-if="chain" class="badge chain-chip" :class="chainClass(chain)" :title="chainLabel(chain)">
              {{ chainLabel(chain) }}
            </span>
            <span class="spacer" />
            <button v-if="canManage" class="btn-ghost btn-sm danger" :disabled="pruning || loading" aria-label="清理旧日志" @click="openPrune">
              <Icon name="trash" :size="14" /><span class="tool-label">清理旧日志</span>
            </button>
            <button class="btn-ghost btn-sm" :disabled="verifying" aria-label="校验完整性" @click="verifyChain">
              <Icon name="shield" :size="14" /><span class="tool-label">{{ verifying ? '校验中…' : '校验完整性' }}</span>
            </button>
            <button class="btn-ghost btn-sm" :disabled="exporting || total === 0" aria-label="导出 CSV" @click="exportCsv">
              <Icon name="download" :size="14" /><span class="tool-label">{{ exporting ? '导出中…' : '导出 CSV' }}</span>
            </button>
            <button class="btn-ghost btn-sm" :disabled="loading" aria-label="重置筛选" @click="reset"><Icon name="refresh" :size="14" /><span class="tool-label">重置</span></button>
            <RefreshBtn :disabled="loading" sm @click="load" />
          </div>
          <div class="t-scroll">
          <table class="fixed" v-table-nav>
            <!-- 列宽：目标为唯一弹性列；时间/结果/箭头列定宽，避免 16 字符时间戳换行。 -->
            <colgroup>
              <col class="w-atime" /><col class="w-aactor" /><col class="w-aaction" /><col class="w-atarget" /><col class="w-aresult" /><col class="w-achev" />
            </colgroup>
            <thead>
              <tr><th>时间</th><th>操作人</th><th>动作</th><th>目标</th><th>结果</th><th /></tr>
            </thead>
            <tbody>
              <template v-for="(a, i) in rows" :key="a.id ?? i">
                <tr class="data-row" @click="toggle(i)">
                  <td class="muted nowrap">{{ fmtDateTime(a.ts) }}</td>
                  <td class="ellipsis-col" :title="a.actor">{{ a.actor }}</td>
                  <td class="mono">{{ a.action }}</td>
                  <td class="muted ellipsis-col" :title="a.target || ''">{{ a.target || '—' }}</td>
                  <td><span class="badge" :class="resClass(a.result)">{{ auditResultLabel(a.result) }}</span></td>
                  <td class="nowrap chev-cell">
                    <Icon name="chevron" :size="14" :class="{ rot: expanded === i }" />
                  </td>
                </tr>
                <tr v-if="expanded === i" class="detail-row">
                  <td colspan="6">
                    <div class="detail">
                      <div><span class="k">记录 ID</span><span class="mono">{{ a.id ?? '—' }}</span></div>
                      <div><span class="k">来源 IP</span><span class="mono">{{ a.actor_ip || '—' }}</span></div>
                      <div v-if="prettyDetail(a.detail_json)">
                        <span class="k">详情</span>
                        <pre class="mono detail-json">{{ prettyDetail(a.detail_json) }}</pre>
                      </div>
                    </div>
                  </td>
                </tr>
              </template>
              <tr v-if="!rows.length">
                <td colspan="6"><EmptyState title="暂无匹配的审计记录" /></td>
              </tr>
            </tbody>
          </table>
          </div>
          <!-- 分页脚：放在 .t-scroll 之外、同一张卡片内底部（整页定高布局，分页条贴底）。
               「全部」档位由 load() 分块拉取（fetchAllPages），触顶时上方有可见提示。 -->
          <TablePager :total="total" :page="page" :size="pageSize" :page-count="totalPages"
            @update:page="goto" @update:size="changeSize" />
        </div>
      </template>
    </template>
    <ConfirmDialog
      :open="pruneOpen"
      title="清理旧审计日志？"
      detail="仅删除最旧的历史记录（按保留天数 / 行数上限），不会改动链路末端记录，也不支持指定删除某几条。清理后可点「校验完整性」确认哈希链状态。"
      danger
      @confirm="doPrune"
      @cancel="pruneOpen = false"
    >
      <label class="prune-field">保留最近
        <input v-model.number="pruneDays" type="number" min="1" max="3650" aria-label="保留最近天数" /> 天
      </label>
      <label class="prune-field">最多保留
        <input v-model.number="pruneMax" type="number" min="1" max="10000000" aria-label="最多保留行数" /> 行
      </label>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.box { height: 300px; border-radius: var(--radius); }
.nowrap { white-space: nowrap; }

/* 筛选栏 */
.filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 12px; }
.filters input, .filters select {
  background: var(--c-bg); border: 1px solid var(--c-border); color: var(--c-text);
  border-radius: var(--radius-sm); padding: 7px 10px; font-size: var(--fs-13); font-family: inherit;
  /* main.css 的 input,select{width:100%} 会把筛选框拉满整行；flex 条里须显式收回。
     box-sizing 让 padding/border 计入 flex-basis，宽度即所见。 */
  width: auto; box-sizing: border-box; }
/* 不再让文本框 grow 吸收整行余量（实测 1920 下各被撑到 792px、下拉到 1594px）。
   固定基准、窄屏可收缩后换行；datetime 仍由下方 .dt 规则单独定 170px。 */
.filters input { flex: 0 1 180px; min-width: 140px; }
.filters select { flex: 0 1 140px; min-width: 120px; }
/* 时间列：显式「起始 / 截止」标签——datetime-local 空值无法用 placeholder 说明（评估 C5）。
   nowrap 必要：flex 收缩会把两个字断成两行（实测「起/始」竖排）。 */
.filters .dt { display: flex; align-items: center; gap: 6px; flex: 0 1 auto;
  font-size: var(--fs-12); color: var(--c-text-dim); white-space: nowrap; }
.filters .dt .dt-tz { font-size: 10px; letter-spacing: .04em; color: var(--c-text-mute); }
/* 时区标签必须**始终占位**，只在非 UTC 时隐藏。此前用 v-if：配置从本地切到
   UTC 时两个标签同时出现，筛选条瞬间多出 48px 宽度、整行折行，LABEL.dt 下移
   48px（实测 CLS 0.039）。保留占位后首屏与切换后布局一致。 */
.filters .dt .dt-tz-hold { visibility: hidden; }
.filters .dt-field { position: relative; display: inline-flex; flex: 0 1 170px; }
.filters .dt-field input[type=datetime-local] { width: 100%; }
/* 占位覆盖层：datetime-local 原生占位符由浏览器 locale 画（本机 zh-CN 是「年/月/日 --:--」，
   部分环境画成 yyyy/mm/日），placeholder 属性 / color / lang 均改不动它。空值时用
   pointer-events:none 的层物理盖住，统一显示中文「年/月/日」；点击穿过它仍可点右侧日历图标选日期。
   键盘编辑已由 onDateKeydown 拦掉（放行 Tab/Enter/Esc 保证可导航），故无需聚焦/敲键状态机——值非空才撤层。 */
.filters .dt-field .dt-ph {
  position: absolute; left: 1px; top: 1px; bottom: 1px; right: 30px;
  display: flex; align-items: center; padding: 0 10px;
  background: var(--c-bg); color: var(--c-text-dim);
  font-size: var(--fs-13); white-space: nowrap; pointer-events: none; }
.filters .quick { display: flex; align-items: center; gap: 6px; }
/* 「筛选」主操作单独靠右，与前面的筛选控件分开；margin-left:auto 吃掉左侧余量。 */
.filters .filter-submit { margin-left: auto; }
/* 表格高度由 .list-fill / .list-card 的 flex 分配（main.css），不再按筛选栏
   高度猜 `100vh - 430px`：外层的整页定高已经让表格自滚、分页条贴底。 */

/* 表格。⚠️ 行类名不得用 .row：main.css 的 .row 是表单行布局（display:flex），
   会把 tr 变成 flex 容器——整行内容叠挤、不按列对齐（实测 trDisp=flex）。 */
.data-row { cursor: pointer; }
.data-row:hover { background: var(--c-hover); }
/* chev 列宽由 colgroup（w-achev 40px）决定；此前 scoped 的 width:1% 叠加在
   fixed 布局上把该列压到 26px，icon 溢出（scrollWidth 40 > clientWidth 26）。 */
.chev-cell { color: var(--c-text-dim); }
/* chevron 默认朝右；展开时转 90° 朝下（ICONS 无 chevron-down，复用同一个） */
.rot { transform: rotate(90deg); transition: transform .15s ease; }
.detail-row td { background: var(--c-surface-2); }
.detail { display: flex; flex-direction: column; gap: 6px; padding: 4px 2px; }
.detail > div { display: flex; gap: 10px; align-items: flex-start; }
.k { color: var(--c-text-dim); font-size: var(--fs-12-5); min-width: 64px; }
.detail-json {
  margin: 0; padding: 8px 10px; border-radius: var(--radius-sm);
  background: var(--c-bg); border: 1px solid var(--c-border);
  font-size: var(--fs-12); white-space: pre-wrap; word-break: break-all; flex: 1; }

/* 校验结论徽标：结论可能较长（含条数与说明），允许换行但别撑破工具条 */
.chain-chip { white-space: normal; max-width: 46ch; line-height: 1.45; }

/* 结果徽标 */
.b-ok { color: var(--c-ok); }
.b-bad { color: var(--c-danger); }
.b-wait { color: var(--c-warn); }

/* 审计表列宽（站点表范式）：目标为唯一弹性列；时间/结果/箭头列定宽不换行。 */
col.w-atime { width: 160px; }
col.w-aactor { width: 9%; }
col.w-aaction { width: 11%; }
col.w-atarget { width: auto; }
col.w-aresult { width: 80px; }
col.w-achev { width: 40px; }
.prune-field { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-13); }
.prune-field input { width: 96px; }
</style>
