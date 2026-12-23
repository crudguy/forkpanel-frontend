<script setup lang="ts">
/**
 * 仪表盘（概览首页）。
 *
 * 设计：能力缺失时不渲染假数据（沿用原有纪律）；实时数据经 SSE，nano 档位退化为轮询。
 * 指标来源 /api/v1/system/overview，实时增量由 /api/v1/events/metrics 推送（字段同 overview 子集）。
 */
import { onMounted, onUnmounted, ref, computed, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { usePolling } from '@/composables/usePolling'
import { api } from '@/api/client'
import { API } from '@/api/endpoints'
import { CAP, fmtDateTime, fmtUptime } from '@/api/types'
import MetricCard from '@/components/MetricCard.vue'
import SkeletonCard from '@/components/SkeletonCard.vue'
import { deriveTodos, splitTodos, makeIgnore, type TodoItem, type TodoIgnore, type TodoKind } from '@/composables/dashboardTodos'
import { systemLabel } from '@/composables/systemLabel'
import Icon from '@/components/Icon.vue'
import InlineRemark from '@/components/InlineRemark.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import EmptyState from '@/components/EmptyState.vue'
import HintTip from '@/components/HintTip.vue'
import { useModal } from '@/composables/useModal'
import { toast, toastError } from '@/composables/useToast'
import { useServerNotes } from '@/composables/useServerNotes'
import { useDashboardLayout } from '@/composables/useDashboardLayout'
import { useDashboardStatus } from '@/composables/useDashboardStatus'
import { useDashboardOverview } from '@/composables/useDashboardOverview'
import { useMetricTip } from '@/composables/useMetricTip'
import type { ReadinessCheckId, ReadinessPayload } from '@/api/types'
import { READINESS_ITEMS, readinessSummary } from '@/composables/readiness'

const auth = useAuthStore()

// ── 本机便签（025）：抽到 composable，作为大视图拆分样板 ──
const {
  notes, noteLoaded, adding, delNote, noteErr,
  canManage: canSystemManage,
  loadNotes, saveNote, saveNew, doDeleteNote, noteTime,
} = useServerNotes(() => auth.can('system.manage'))

// ── 概览指标：拉取 / SSE 合并 / 派生读数 / 卡片 / 告警都在 composable ──
// 视图只保留生命周期接线（何时轮询、何时连 SSE）；格式化与阈值口径见
// dashboardMetrics.ts（纯函数，单独单测）。
const {
  ov, ovError, apply, poll,
  cpu, memPct, ovCards, hot, alerts,
} = useDashboardOverview()

let es: EventSource | undefined
// 轮询档（nano 档没有 SSE）：10s 一轮，隐藏暂停交给 usePolling。
// pollingMode 为假时链空转（tick 里被 enabled 拦下），与 SSE 分支互斥不双跑。
usePolling({ fn: poll, ms: 10_000, enabled: () => auth.pollingMode })

// 运行状态磁贴（服务 / 容器 / 网站 / 备份）单独一轮：30s 比指标卡的 10s 更克制，
// 四路请求合起来不轻；隐藏暂停 / 回可见补拉由 usePolling 统一处理。
usePolling({ fn: () => loadStatusAndTodos(), ms: 30_000, enabled: () => auth.supported(CAP.METRICS_READ) })

// ── 指标卡 hover 悬浮详情 + Top 5 进程 ──
// 定位夹紧 / 翻转、进程懒加载 + 5s TTL、切卡后旧响应失效都在 useMetricTip；
// 视图只负责模板与卡片事件。
const {
  tipCard, tipDetail, tipStyle, tipVisible,
  showTip, hideTip,
  tipProcSort, tipProcs, tipProcLoading, tipProcErr,
  fmtMem,
} = useMetricTip({
  ov,
  pollingMode: () => auth.pollingMode,
  processSupported: () => auth.supported(CAP.PROCESS_LIST),
  blocked: () => !!dragId.value || layoutOpen.value,
})

// ── 运行状态总览（侧边栏已承担导航职能，这里只呈现真实状态）──
// 四路抓取 / 失败可见性 / 证书单独加载 / 容器能力双轨都在 useDashboardStatus，
// 视图只消费磁贴数据与跳转目标。
const {
  svc, site, wafSites, bk, certs, certsReady, containerSupported,
  statusErr,
  svcView, ctView, siteView, bkView, svcTo,
  loadStatus, loadCerts, loadStatusAndTodos,
} = useDashboardStatus()

const sysInfo = computed(() => {
  const p = auth.platform
  return [
    { k: '系统', v: systemLabel(p) },
    { k: '内核', v: p?.kernel || '—' },
    { k: '架构', v: p?.arch || '—' },
    { k: '初始化', v: p?.init || '—' },
    { k: '档位', v: auth.me?.tier || '—' },
    { k: '运行时长', v: ov.value?.uptime_sec != null ? fmtUptime(ov.value.uptime_sec) : '—' },
    { k: '公网 IP', v: ov.value?.public_ip || '—' },
  ]
})

// 救火捷径（`hot`）与告警条（`alerts`）由 useDashboardOverview 提供：
// 阈值与指标卡上色同源，避免同一张卡出现两套口径。

/**
 * 「需要关注」待办：五条数据源全部来自本节已有的抓取结果，零新增接口。
 * 数据未就绪/抓取失败时对应源不产生条目（由 deriveTodos 的 ready 门控保证）。
 * 证书能力整体不支持时 loadCerts 不请求、certsReady 保持 false，亦不产生条目。
 */
const todos = computed<TodoItem[]>(() => deriveTodos({
  certsReady: certsReady.value,
  certs: certs.value.map(c => ({ id: c.id, domain: c.domain, days_left: c.days_left })),
  backupsReady: bk.value.ok,
  backups: bk.value.plans,
  servicesReady: svc.value.ok,
  failedServices: svc.value.failed,
  sitesReady: site.value.ok,
  sites: wafSites.value,
  mfaEnabled: auth.me?.mfa_enabled,
  now: Math.floor(Date.now() / 1000),
}))

// ── 043：忽略 / 延后 ──
// 记录按登录用户存服务端（/user/preferences），跨设备同步且互不干扰。
// 语义见 dashboardTodos.ts：到期恢复；指纹（等级 + 数量档）变化也恢复，
// 所以「忽略一次」不会把后续恶化永久藏起来。
const ignores = ref<TodoIgnore[]>([])
const ignoresLoaded = ref(false)
/** 已忽略区的展开态：默认收起，卡片头保留入口，永远不会「看不见被藏了什么」。 */
const ignoredOpen = ref(false)

async function loadIgnores() {
  try {
    const r = await api.get<{ todo_ignores?: TodoIgnore[] }>(API.preferences.self())
    ignores.value = Array.isArray(r?.todo_ignores) ? r.todo_ignores : []
  } catch {
    // 读失败退化为「没有任何忽略」：宁可多提示几条，也不能因为偏好读不到就把待办藏掉
    ignores.value = []
  } finally {
    ignoresLoaded.value = true
  }
}

/** 整体替换忽略列表（服务端语义同 PATCH）；失败回滚，避免界面与服务端长期分叉。 */
async function saveIgnores(next: TodoIgnore[], silent = false) {
  const prev = ignores.value
  ignores.value = next
  try {
    const r = await api.patch<{ todo_ignores?: TodoIgnore[] }>(API.preferences.self(), { todo_ignores: next })
    if (Array.isArray(r?.todo_ignores)) ignores.value = r.todo_ignores
  } catch (e) {
    ignores.value = prev
    if (!silent) toastError(e, 'warn')
  }
}

/** 五路数据源各自的就绪态：清理失效记录时必须知道「该类别是不是真的没数据」。 */
const readyKinds = computed<ReadonlySet<TodoKind>>(() => {
  const s = new Set<TodoKind>()
  if (certsReady.value) s.add('cert')
  if (bk.value.ok) s.add('backup')
  if (svc.value.ok) s.add('service')
  if (site.value.ok) s.add('waf')
  if (auth.me?.mfa_enabled !== undefined) s.add('mfa')
  return s
})

const todoSplit = computed(() => splitTodos(
  todos.value, ignores.value, readyKinds.value, Math.floor(Date.now() / 1000)))
const visibleTodos = computed(() => todoSplit.value.visible)
const ignoredTodos = computed(() => todoSplit.value.ignored)

// 失效记录（到期 / 指纹变化 / 问题消失）静默清理。节流 60s：保存失败时不至于
// 每 30s 轮询都重试一次、把控制台刷满；下一次用户操作也会基于 kept 顺带清掉。
let lastPruneAt = 0
watch(todoSplit, (r) => {
  if (!r.stale.length || !ignoresLoaded.value) return
  const now = Date.now()
  if (now - lastPruneAt < 60_000) return
  lastPruneAt = now
  const drop = new Set(r.stale.map(i => `${i.key}|${i.kind}|${i.fp}|${i.until}`))
  const next = ignores.value.filter(i => !drop.has(`${i.key}|${i.kind}|${i.fp}|${i.until}`))
  if (next.length !== ignores.value.length) void saveIgnores(next, true)
})

// ── 忽略动作菜单（单例，Teleport 到 body） ──
const ignoreMenu = ref<{ todo: TodoItem; style: Record<string, string> } | null>(null)
/** 危险级永久忽略的二次确认目标 */
const confirmIgnore = ref<TodoItem | null>(null)
const IGNORE_MENU_W = 208

function openIgnoreMenu(t: TodoItem, e: Event) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  let left = rect.right - IGNORE_MENU_W
  left = Math.max(8, Math.min(left, window.innerWidth - IGNORE_MENU_W - 8))
  // 默认贴按钮下方；下方放不下（距底 < 200px）就翻到上方
  const below = rect.bottom + 210 < window.innerHeight
  const top = below ? rect.bottom + 4 : rect.top
  ignoreMenu.value = {
    todo: t,
    style: { left: left + 'px', top: top + 'px', transform: below ? 'none' : 'translateY(-100%) translateY(-4px)' },
  }
}
function closeIgnoreMenu() { ignoreMenu.value = null }

/** 记录一条忽略：days = 0 表示不再提示；否则 until = now + days。 */
function applyIgnore(days: number) {
  const m = ignoreMenu.value
  if (!m) return
  const t = m.todo
  ignoreMenu.value = null
  if (days === 0 && t.level === 'danger') { confirmIgnore.value = t; return }
  commitIgnore(t, days)
}
function commitIgnore(t: TodoItem, days: number) {
  const until = days === 0 ? 0 : Math.floor(Date.now() / 1000) + days * 86_400
  // 底稿用 kept：顺带清掉已失效的旧记录，避免用户每次操作都要等一次 prune
  const next = [...todoSplit.value.kept.filter(i => i.key !== t.id), makeIgnore(t, until)]
  void saveIgnores(next)
  toast(days === 0 ? '已忽略该项提示' : `已延后 ${days} 天提醒`)
}
function doIgnoreForever() {
  const t = confirmIgnore.value
  confirmIgnore.value = null
  if (t) commitIgnore(t, 0)
}
/** 全部忽略：只收起当前可见项（已忽略的不动）；含危险级时先确认。 */
const confirmIgnoreAll = ref(false)
function ignoreAll() {
  const list = visibleTodos.value
  if (!list.length) return
  if (list.some(t => t.level === 'danger')) { confirmIgnoreAll.value = true; return }
  commitIgnoreAll()
}
function commitIgnoreAll() {
  const list = visibleTodos.value
  if (!list.length) return
  const ids = new Set(list.map(t => t.id))
  const next = [...todoSplit.value.kept.filter(i => !ids.has(i.key)), ...list.map(t => makeIgnore(t, 0))]
  void saveIgnores(next)
  toast(`已忽略 ${list.length} 项提示`)
}
function doIgnoreAll() {
  confirmIgnoreAll.value = false
  commitIgnoreAll()
}
function restoreTodo(t: TodoItem) {
  const next = todoSplit.value.kept.filter(i => i.key !== t.id)
  void saveIgnores(next)
  toast('已恢复该提示')
}

// ── 卡片布局（A1 个性化）：顺序 + 显隐，存后端 /api/v1/settings/dashboard ──
// 状态/拖拽/保存抽到 composable（大视图拆分样板）；本视图只保留弹窗锚点与文案。
// 编辑需 settings.manage（布局是面板级共享配置）；读取对全员开放。
const canLayout = computed(() => auth.can('settings.manage'))
const {
  layoutOpen, dragId, shownCards,
  loadLayout, ensureLayout, toggleCard,
  onDragStart, onDropOn, onCardKeydown,
} = useDashboardLayout({
  canLayout,
  cards: () => ovCards.value,
  onBeforeDrag: () => hideTip(),
})
const CARD_LABEL: Record<string, string> = { cpu: 'CPU', mem: '内存', disk: '磁盘', load: '负载', net: '网络' }

// ── 首启就绪检查清单（P1-10） ──
// 只读提示（detected）来自后端真实状态；勾选是运维确认，需 settings.manage。
const canManageReadiness = computed(() => auth.can('settings.manage'))
const readiness = ref<ReadinessPayload | null>(null)
const readinessOpen = ref(false)
const readinessErr = ref('')
const readinessBusy = ref<ReadinessCheckId | null>(null)
const readinessInit = ref(false)
const readinessDone = computed(() => readiness.value?.ready === true)
const readinessCount = computed(() => {
  const r = readiness.value
  if (!r) return ''
  const s = readinessSummary(r.checks)
  return `${s.checked}/${s.total}`
})

async function loadReadiness() {
  readinessErr.value = ''
  try {
    const r = await api.get<ReadinessPayload>(API.settings.readiness())
    readiness.value = r
    // 首次加载按就绪状态给默认展开态：未就绪摊开待办，已就绪先收起；
    // 此后勾选/重试都不覆盖用户手动的展开/收起。
    if (!readinessInit.value) {
      readinessInit.value = true
      readinessOpen.value = !r.ready
    }
  } catch (e) { readinessErr.value = (e as { message?: string })?.message || '加载失败' }
}

async function toggleReadiness(id: ReadinessCheckId) {
  if (!canManageReadiness.value || !readiness.value || readinessBusy.value) return
  const next = { ...readiness.value.checks, [id]: !readiness.value.checks[id] }
  readinessBusy.value = id
  try {
    // 勾选结果就地由复选框 + readiness-count（x/6）+ 已就绪徽章表达，
    // 不再弹「已记录 / 已取消标记」这类冗余 toast（2026-12-23 裁决）。
    // 失败仍由下方 toastError 可见提示，不静默。
    readiness.value = await api.put<ReadinessPayload>(API.settings.readiness(), { checks: next })
  } catch (e) { toastError(e, 'warn') }
  finally { readinessBusy.value = null }
}

function detectedHint(id: ReadinessCheckId): string {
  const d = readiness.value?.detected
  if (!d) return ''
  if (id === 'tls') return d.tls ? '检测：面板已启用 TLS' : (d.localhost_only ? '检测：当前仅回环监听' : '')
  if (id === 'mfa') return d.mfa ? '检测：当前账号已启用 MFA' : '检测：当前账号未启用 MFA'
  if (id === 'alert_watch') return d.alert_watch ? '检测：已配置告警通道' : '检测：未配置告警通道'
  return ''
}


const layoutBox = ref<HTMLElement | null>(null)
const { close: closeLayout } = useModal(() => layoutOpen.value, layoutBox, () => (layoutOpen.value = false))

onMounted(async () => {
  await auth.loadMe()
  void loadNotes()
  void loadLayout()
  void loadReadiness()
  void loadIgnores()
  if (!auth.supported(CAP.METRICS_READ)) return
  await poll()
  await loadStatusAndTodos()
  if (auth.pollingMode) {
    // 轮询由上面的 usePolling 负责（链在 setup 时已建，此处无需再启动）
  } else {
    es = new EventSource(API.events.metrics())
    // 断线必须在页面上可见；重连成功即清掉提示，避免面板长期停在旧读数却毫无迹象
    es.onerror = () => { ovError.value = '实时指标连接中断，正在重连…' }
    es.onopen = () => { ovError.value = '' }
    es.addEventListener('metrics', (ev) => {
      try { apply(JSON.parse((ev as MessageEvent).data)) } catch { /* 忽略坏帧 */ }
    })
  }
})
onUnmounted(() => { es?.close() })
</script>

<template>
  <div class="dash">
    <!-- 不支持资源监控：仅提示 + 本机便签（便签不依赖 metrics 能力，能力缺失时它是页面上唯一的卡片） -->
    <template v-if="!auth.supported(CAP.METRICS_READ)">
      <p class="muted">
        当前环境不支持资源监控（{{ auth.capabilities[CAP.METRICS_READ]?.reason ?? '未知原因' }}）
      </p>
      <section class="card server-note">
        <div class="sec-head">
          <Icon name="note" :size="16" /><span>本机便签</span>
          <button v-if="canSystemManage && noteLoaded && !adding" class="btn-ghost btn-sm note-add"
            @click="adding = true">
            <Icon name="plus" :size="13" />添加
          </button>
        </div>
        <p v-if="noteErr" class="err" role="alert">{{ noteErr }}<button class="btn-ghost btn-sm err-retry" type="button" @click="loadNotes">重试</button></p>
        <div v-if="notes.length || adding" class="note-list">
          <div v-for="n in notes" :key="n.id" class="note-row">
            <InlineRemark class="note-body" :model-value="n.content" :editable="canSystemManage && noteLoaded"
              :saver="(v: string) => saveNote(n.id, v)"
              placeholder="点击填写：这台机器是干嘛的、跑着什么、有什么禁忌（如：勿随意重启）…" />
            <template v-if="canSystemManage">
              <span class="note-time" :title="fmtDateTime(n.updated_at)">
                {{ noteTime(n.updated_at) }}
              </span>
              <button class="note-del" aria-label="删除这条便签" title="删除这条便签" @click="delNote = n">
                <Icon name="trash" :size="13" />
              </button>
            </template>
          </div>
          <InlineRemark v-if="adding" model-value="" :editable="true"
            :saver="saveNew" placeholder="写点什么：运维禁忌、网络变更、待办…" />
        </div>
        <EmptyState v-else-if="noteLoaded && !noteErr" title="暂无便签" hint="这台机器是干嘛的、跑着什么、有什么禁忌，写第一条吧。" />
        <p v-else-if="!noteLoaded" class="muted">加载中…</p>
      </section>
    </template>

    <template v-else>
      <p v-if="ovError" class="err" role="alert">{{ ovError }}<button class="btn-ghost btn-sm err-retry" type="button" @click="poll()">重试</button></p>
      <!-- 首屏骨架（审计 U11）：ov 尚未到达且无误时，用与 MetricCard 同形的 SkeletonCard
           占位，列数与真实卡片一致、零跳动；此前写死 height:96px 的方块与各卡基线不齐。 -->
      <div v-else-if="!ov" class="grid" :class="`cols-${Math.max(1, shownCards.length)}`">
        <SkeletonCard v-for="c in shownCards" :key="c.id" :progress="c.progress !== undefined" :ring="c.shape === 'ring'" />
      </div>
      <!-- 指标卡（A1 个性化）：顺序/显隐按后端布局渲染；管理员可拖拽排序 -->
      <div v-else class="grid" :class="`cols-${Math.max(1, shownCards.length)}`">
        <MetricCard v-for="c in shownCards" :key="c.id" v-bind="c"
          tabindex="0"
          :aria-keyshortcuts="canLayout ? 'Alt+ArrowLeft Alt+ArrowRight' : undefined"
          :draggable="canLayout"
          :class="[{ 'card-drag': canLayout }, { dragging: dragId === c.id }]"
          @dragstart="onDragStart(c.id as string, $event); hideTip()"
          @dragover.prevent
          @drop.prevent="onDropOn(c.id as string)"
          @dragend="dragId = null"
          @mouseenter="showTip(c, $event)"
          @mouseleave="hideTip"
          @focus="showTip(c, $event)"
          @blur="hideTip"
          @keydown="onCardKeydown(c.id as string, $event)" />
      </div>

      <!-- 高负载时的救火捷径：只在异常时出现，避免常态占视觉位 -->
      <div v-if="hot" class="hot-tip">
        <Icon name="alert" :size="15" />
        <span>资源占用偏高：CPU {{ cpu }}% · 内存 {{ memPct.toFixed(0) }}%</span>
        <RouterLink to="/system/procs" class="btn-ghost btn-sm">查看占用进程</RouterLink>
      </div>

      <!-- 需要关注：待办驱动概览——把已有的真实状态聚成「今天该处理什么」，一条一键直达。
           数据未就绪/抓取失败时对应源不产生条目（deriveTodos 门控），全健康则给正向状态。 -->
      <section class="card todos">
        <div class="sec-head">
          <Icon name="alert" :size="16" /><span>需要关注</span>
          <span v-if="visibleTodos.length" class="todo-count">{{ visibleTodos.length }} 项待处理</span>
          <button v-if="visibleTodos.length" class="todo-ignore-all" type="button" @click="ignoreAll">全部忽略</button>
          <button v-if="ignoredTodos.length" class="todo-ignored-btn" type="button"
            :aria-expanded="ignoredOpen" @click="ignoredOpen = !ignoredOpen">
            已忽略 {{ ignoredTodos.length }} 项
          </button>
        </div>
        <ul v-if="visibleTodos.length" class="todo-list">
          <li v-for="t in visibleTodos" :key="t.id" class="todo-row">
            <RouterLink :to="t.to" class="todo-link">
              <span class="badge" :class="t.level === 'danger' ? 'badge-danger' : 'badge-warn'">
                {{ t.level === 'danger' ? '严重' : '注意' }}
              </span>
              <span class="todo-msg">{{ t.message }}</span>
            </RouterLink>
            <button class="todo-ignore" type="button" title="忽略 / 稍后提醒"
              :aria-label="`忽略：${t.message}`" @click="openIgnoreMenu(t, $event)">忽略</button>
          </li>
        </ul>
        <div v-else-if="!ignoredTodos.length" class="todo-ok"><span class="badge badge-ok">正常</span> 暂无需要关注的事项</div>
        <div v-else class="todo-ok"><span class="badge badge-ok">正常</span> 待处理项已全部忽略，可在上方展开恢复</div>

        <!-- 已忽略区：忽略不是删除——始终留入口，逐条可恢复 -->
        <div v-if="ignoredOpen && ignoredTodos.length" class="todo-ignored-list">
          <div v-for="t in ignoredTodos" :key="t.id" class="todo-ignored-row">
            <span class="badge" :class="t.level === 'danger' ? 'badge-danger' : 'badge-warn'">
              {{ t.level === 'danger' ? '严重' : '注意' }}
            </span>
            <span class="todo-msg">{{ t.message }}</span>
            <button class="btn-ghost btn-sm" type="button" @click="restoreTodo(t)">恢复</button>
          </div>
        </div>
      </section>

<!-- 首启就绪检查清单（P1-10）：部署硬约束产品化；未全勾显式“未就绪” -->
      <section v-if="readiness || readinessErr" class="card readiness" :class="readinessDone ? 'ready-ok' : 'ready-warn'">
        <div class="sec-head">
          <Icon name="shield" :size="16" /><span>部署就绪</span>
          <span class="badge" :class="readinessDone ? 'badge-ok' : 'badge-warn'">
            {{ readinessDone ? '已就绪' : '未就绪' }}
          </span>
          <span v-if="readiness" class="muted readiness-count">{{ readinessCount }}</span>
          <button class="btn-ghost btn-sm readiness-toggle" type="button"
            :aria-expanded="readinessOpen ? 'true' : 'false'"
            @click="readinessOpen = !readinessOpen">
            {{ readinessOpen ? '收起' : '展开' }}
          </button>
        </div>
        <p class="muted readiness-lead">
          面向单机公网部署的最小硬约束清单；勾选表示你已确认完成（状态跨浏览器持久保存）。
        </p>
        <p v-if="readinessErr" class="err" role="alert">{{ readinessErr }}<button class="btn-ghost btn-sm err-retry" type="button" @click="loadReadiness">重试</button></p>
        <ul v-if="readinessOpen && readiness" class="readiness-list">
          <li v-for="it in READINESS_ITEMS" :key="it.id" class="readiness-item">
            <label class="readiness-row">
              <input type="checkbox" :checked="!!readiness.checks[it.id]"
                :disabled="!!readinessBusy || !canManageReadiness"
                @change="toggleReadiness(it.id)" />
              <span class="readiness-main">
                <span class="readiness-label">{{ it.label }}</span>
                <span class="readiness-hint muted">{{ it.hint }}</span>
                <span v-if="detectedHint(it.id)" class="readiness-detected">{{ detectedHint(it.id) }}</span>
              </span>
            </label>
            <RouterLink v-if="it.action" class="readiness-link muted" :to="it.action.to">{{ it.action.label }}</RouterLink>
          </li>
        </ul>
      </section>

<!-- 运行状态总览（侧边栏已承担导航职能，这里只呈现真实状态） -->
      <section class="card">
        <div class="sec-head"><Icon name="gauge" :size="16" /><span>运行状态</span></div>
        <!-- P1-20：部分磁贴抓取失败时给出原因与重试（与指标卡 ovError 同范式）；
              磁贴本身显示「加载失败」，这条错误条说明失败原因，重试会重抓全部四路。 -->
        <p v-if="statusErr" class="err" role="alert">部分运行状态加载失败：{{ statusErr }}<button class="btn-ghost btn-sm err-retry" type="button" @click="loadStatus">重试</button></p>
        <div class="status">
          <RouterLink :to="svcTo" class="st-tile">
            <span class="st-dot" :class="svcView.tone" />
            <span class="st-ico"><Icon name="server" :size="18" /></span>
            <span class="st-main">服务</span>
            <span class="st-sub">{{ svcView.text }}</span>
          </RouterLink>
          <RouterLink v-if="containerSupported" to="/containers" class="st-tile">
            <span class="st-dot" :class="ctView.tone" />
            <span class="st-ico"><Icon name="docker" :size="18" /></span>
            <span class="st-main">容器</span>
            <span class="st-sub">{{ ctView.text }}</span>
          </RouterLink>
          <RouterLink to="/sites" class="st-tile">
            <span class="st-dot" :class="siteView.tone" />
            <span class="st-ico"><Icon name="globe" :size="18" /></span>
            <span class="st-main">网站</span>
            <span class="st-sub">{{ siteView.text }}</span>
          </RouterLink>
          <RouterLink to="/backups" class="st-tile">
            <span class="st-dot" :class="bkView.tone" />
            <span class="st-ico"><Icon name="archive" :size="18" /></span>
            <span class="st-main">备份</span>
            <span class="st-sub">{{ bkView.text }}</span>
          </RouterLink>
        </div>
      </section>

      <!-- 系统信息 + 告警与事件 + 本机便签：三列同行、统一卡片样式；
           ≤1180px 退化为两列、≤720px 单列（与指标卡栅格一致）。 -->
      <div class="grid cols-3">
        <section class="card info">
          <div class="sec-head"><Icon name="server" :size="16" /><span>系统信息</span></div>
          <dl>
            <div v-for="row in sysInfo" :key="row.k" class="row">
              <dt>{{ row.k }}</dt><dd>{{ row.v }}</dd>
            </div>
          </dl>
        </section>

        <section class="card alerts">
          <div class="sec-head"><Icon name="alert" :size="16" /><span>告警与事件</span></div>
          <ul v-if="alerts.length">
            <li v-for="(a, i) in alerts" :key="i">
              <!-- 等级文字化（审计 P11）：仅靠 dot 颜色色盲/读屏无法分辨 -->
              <span class="dot" :class="a.level === 'danger' ? 'danger' : a.level === 'warn' ? 'warn' : 'ok'"
                :aria-label="a.level === 'danger' ? '严重' : a.level === 'warn' ? '警告' : '提示'" />
              <span class="a-lv">{{ a.level === 'danger' ? '严重' : a.level === 'warn' ? '警告' : '提示' }}</span>
              <span class="a-msg">{{ a.message }}</span>
            </li>
          </ul>
          <div v-else class="ok-state"><span class="dot ok" /> 系统运行正常，无活跃告警</div>
        </section>

        <section class="card server-note">
          <div class="sec-head">
            <Icon name="note" :size="16" /><span>本机便签</span>
            <button v-if="canSystemManage && noteLoaded && !adding" class="btn-ghost btn-sm note-add"
              @click="adding = true">
              <Icon name="plus" :size="13" />添加
            </button>
          </div>
          <p v-if="noteErr" class="err" role="alert">{{ noteErr }}<button class="btn-ghost btn-sm err-retry" type="button" @click="loadNotes">重试</button></p>
          <div v-if="notes.length || adding" class="note-list">
            <div v-for="n in notes" :key="n.id" class="note-row">
              <InlineRemark class="note-body" :model-value="n.content" :editable="canSystemManage && noteLoaded"
                :saver="(v: string) => saveNote(n.id, v)"
                placeholder="点击填写：这台机器是干嘛的、跑着什么、有什么禁忌（如：勿随意重启）…" />
              <template v-if="canSystemManage">
                <span class="note-time" :title="fmtDateTime(n.updated_at)">
                  {{ noteTime(n.updated_at) }}
                </span>
                <button class="note-del" aria-label="删除这条便签" title="删除这条便签" @click="delNote = n">
                  <Icon name="trash" :size="13" />
                </button>
              </template>
            </div>
            <InlineRemark v-if="adding" model-value="" :editable="true"
              :saver="saveNew" placeholder="写点什么：运维禁忌、网络变更、待办…" />
          </div>
          <EmptyState v-else-if="noteLoaded && !noteErr" title="暂无便签" hint="这台机器是干嘛的、跑着什么、有什么禁忌，写第一条吧。" />
          <p v-else-if="!noteLoaded" class="muted">加载中…</p>
        </section>
      </div>
    </template>

    <!-- 指标卡 hover 悬浮详情：单例浮层，Teleport 到 body 避免被祖先裁切；
          pointer-events:none 保证鼠标移出卡片即隐藏、不抢 hover、无闪烁。 -->
    <Teleport to="body">
      <Transition name="mtip">
        <div v-if="tipVisible && tipCard && tipDetail" class="m-tip" :class="`tone-${tipDetail.tone}`"
             :style="tipStyle" role="tooltip">
          <div class="m-tip-head">
            <span v-if="tipCard.icon" class="ico"><Icon :name="tipCard.icon" :size="16" /></span>
            <span class="m-tip-label">{{ tipCard.label }}</span>
            <span class="badge">{{ tipDetail.status }}</span>
          </div>
          <div class="m-tip-val">
            <span class="num">{{ tipCard.value }}</span>
            <em v-if="tipCard.unit">{{ tipCard.unit }}</em>
            <span v-if="tipCard.sub" class="sub2">{{ tipCard.sub }}</span>
          </div>
          <dl class="m-tip-rows">
            <div v-for="r in tipDetail.rows" :key="r.k" class="row">
              <dt>{{ r.k }}</dt><dd>{{ r.v }}</dd>
            </div>
          </dl>
          <div v-if="tipProcSort && auth.supported(CAP.PROCESS_LIST)" class="m-tip-procs">
            <div class="m-tip-procs-head">
              <span>Top 5 进程</span>
              <span class="m-tip-procs-sub">按{{ tipProcSort === 'cpu' ? 'CPU' : '内存' }}</span>
            </div>
            <p v-if="tipProcLoading" class="m-tip-procs-msg">加载中…</p>
            <p v-else-if="tipProcErr" class="m-tip-procs-msg err">{{ tipProcErr }}</p>
            <ul v-else class="m-tip-procs-list">
              <li v-for="(p, i) in tipProcs" :key="p.pid" class="m-tip-proc">
                <span class="rank">{{ i + 1 }}</span>
                <span class="pname" :title="p.cmdline || p.name">{{ p.name }}</span>
                <span class="pval">{{ tipProcSort === 'cpu' ? p.cpu_pct.toFixed(1) + ' %' : fmtMem(p.rss_kib) }}</span>
              </li>
            </ul>
          </div>
        </div>
      </Transition>
    </Teleport>

    <ConfirmDialog :open="!!delNote" danger title="删除便签"
      :detail="delNote ? `将删除便签「${delNote.content.slice(0, 24)}${delNote.content.length > 24 ? '…' : ''}」，且无法恢复。` : ''"
      @confirm="doDeleteNote" @cancel="delNote = null" />

    <!-- 卡片设置弹窗（A1）：显隐开关；顺序在概览页直接拖拽卡片调整。
         浮层 Teleport 到 body：避免祖先出现 backdrop-filter/transform 时被裁切成小盒。 -->
    <Teleport to="body">
    <div v-if="layoutOpen" class="mask" @click.self="closeLayout">
      <div ref="layoutBox" class="modal" role="dialog" aria-modal="true" aria-label="卡片设置">
        <div class="modal-head">
          <h3 class="modal-title">概览卡片</h3>
          <HintTip wide label="概览卡片说明">
            <p>勾选控制显示；在概览页直接<b>拖拽卡片</b>可调整顺序。至少保留一张。</p>
          </HintTip>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeLayout">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <div class="lay-list">
          <label v-for="c in ensureLayout()" :key="c.id" class="lay-row">
            <input type="checkbox" :checked="c.visible" @change="toggleCard(c.id)" />
            <span>{{ CARD_LABEL[c.id] ?? c.id }}</span>
          </label>
        </div>
        <div class="modal-actions">
          <button class="btn-ghost" @click="closeLayout">完成</button>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 忽略菜单：单例浮层，Teleport 到 body（祖先有 backdrop-filter 时 fixed 会被裁）。
         mask 透明全屏，点击任意处关闭。 -->
    <Teleport to="body">
      <div v-if="ignoreMenu" class="todo-menu-mask" @click="closeIgnoreMenu" />
      <div v-if="ignoreMenu" class="todo-menu" :style="ignoreMenu.style" role="menu" aria-label="忽略提示">
        <button role="menuitem" type="button" @click="applyIgnore(1)">1 天内不再提示</button>
        <button role="menuitem" type="button" @click="applyIgnore(7)">7 天内不再提示</button>
        <button role="menuitem" type="button" @click="applyIgnore(30)">30 天内不再提示</button>
        <button role="menuitem" type="button" class="todo-menu-forever" @click="applyIgnore(0)">
          不再提示
        </button>
        <p class="todo-menu-hint">情况变化（数量增加、等级升级）会自动恢复</p>
      </div>
    </Teleport>

    <!-- 危险级永久忽略二次确认：写清「只隐藏当前状态」，不是把风险删掉 -->
    <ConfirmDialog :open="!!confirmIgnore" danger title="不再提示这条严重项"
      :detail="confirmIgnore
        ? `将隐藏「${confirmIgnore.message}」。情况恶化（数量增加或等级升级）时它会自动重新出现。`
        : ''"
      @confirm="doIgnoreForever" @cancel="confirmIgnore = null" />
    <ConfirmDialog :open="confirmIgnoreAll" danger title="全部忽略当前提示"
      :detail="`将隐藏当前 ${visibleTodos.length} 项提示。情况恶化（数量增加或等级升级）时会自动重新出现。`"
      @confirm="doIgnoreAll" @cancel="confirmIgnoreAll = false" />
  </div>
</template>

<style scoped>
.dash { display: flex; flex-direction: column; gap: 18px; }

/* 本机便签（025）：与「系统信息 / 告警与事件」同处一行卡片，去掉独立左边线以统一观感。 */
.note-add { margin-left: auto; }
.note-list { display: flex; flex-direction: column; gap: 10px; }
.note-row { display: flex; align-items: flex-start; gap: 6px; }
.note-row .note-body { flex: 1; min-width: 0; }
.note-time { flex: none; padding-top: 4px; font-size: var(--fs-12); color: var(--c-text-dim); white-space: nowrap; }
.note-del { flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 32px; height: 32px; margin-top: 1px; border: 1px solid transparent; border-radius: var(--radius-chip);
  background: none; color: var(--c-text-dim); cursor: pointer; transition: color .12s ease, background .12s ease; }
.note-del:hover { color: var(--c-danger); background: var(--c-danger-soft); border-color: var(--c-danger-soft); }

.hot-tip { display: flex; align-items: center; gap: 9px; padding: 9px 14px;
           border: 1px solid var(--c-danger); border-radius: var(--radius-sm);
           background: var(--c-danger-soft); color: var(--c-danger); font-size: var(--fs-13-5); }
.hot-tip span { flex: 1; }

/* ── A1 个性化：卡片拖拽与设置弹窗 ── */
.card-drag { cursor: grab; }
.card-drag:active { cursor: grabbing; }
.dragging { opacity: .45; }
.lay-list { display: flex; flex-direction: column; gap: 4px; margin: 4px 0 2px; }
.lay-row { display: flex; align-items: center; gap: 10px; padding: 8px 10px;
  border-radius: var(--radius-xs); cursor: pointer; font-size: var(--fs-13-5); }
.lay-row:hover { background: var(--c-hover); }
/* 原生勾选框复位 width（全局 input{width:100%}） */
.lay-row input { width: auto; }

.sec-head { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: var(--fs-14); margin-bottom: 14px; }
.sec-head :deep(.icon) { color: var(--c-primary); }

/* 需要关注：待办列表，复用全局 badge-* 药丸；整行可点、一键直达对应页。 */
/* 数据到达前后「待办列表 ↔ 正常态」会差一行高度，卡片一缩一放会把下方
   运行状态/系统信息整体顶动（实测 CLS 0.0199、上下摆 26px）。给卡片一个
   稳定的最小高度，内容多时仍自然增高。 */
.card.todos { min-height: 120px; }
.todos .todo-count { margin-left: auto; font-size: var(--fs-12); font-weight: 400; color: var(--c-warn); }
.todo-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.todo-link { display: flex; align-items: center; gap: 11px; padding: 9px 10px; margin: 0 -10px;
  border-radius: var(--radius-xs); text-decoration: none; color: var(--c-text); font-size: var(--fs-13-5);
  transition: background .12s ease; }
.todo-link:hover { background: var(--c-hover); }
.todo-msg { flex: 1; min-width: 0; }
.todo-ok { display: flex; align-items: center; gap: 10px; color: var(--c-text-dim); font-size: var(--fs-13-5); }
/* 行内「忽略」：整行仍是跳转链接，按钮独立在右侧，避免 button 嵌 a 的非法结构 */
.todo-row { display: flex; align-items: center; gap: 2px; }
.todo-row .todo-link { flex: 1; min-width: 0; }
.todo-ignore { flex: none; padding: 2px 8px; border: 1px solid transparent; border-radius: var(--radius-chip);
  background: none; color: var(--c-text-mute); font-size: var(--fs-12); font-weight: 400;
  cursor: pointer; opacity: 0;
  transition: opacity .12s ease, color .12s ease, background .12s ease; }
.todo-row:hover .todo-ignore, .todo-ignore:focus-visible { opacity: 1; }
.todo-ignore:hover { color: var(--c-danger); background: var(--c-danger-soft); }
/* 触屏没有 hover：直接常显，否则功能不可达 */
@media (hover: none) { .todo-ignore { opacity: 1; } }

.todo-ignore-all { display: inline-flex; align-items: center;
  padding: 2px 8px; border: 1px solid var(--c-border); border-radius: 999px;
  background: none; color: var(--c-text-dim); font-size: var(--fs-12); font-weight: 400; cursor: pointer; }
.todo-ignore-all:hover { color: var(--c-danger); border-color: var(--c-danger); background: var(--c-danger-soft); }
.todo-ignored-btn { display: inline-flex; align-items: center; gap: 4px;
  padding: 2px 8px; border: 1px solid var(--c-border); border-radius: 999px;
  background: none; color: var(--c-text-dim); font-size: var(--fs-12); font-weight: 400; cursor: pointer; }
.todo-ignored-btn:hover { color: var(--c-text); border-color: var(--c-border-strong); background: var(--c-hover); }
/* 没有「N 项待处理」时，这个按钮自己靠右 */
.todo-ignore-all, .todos .todo-count + .todo-ignored-btn { margin-left: 8px; }
/* 没有「N 项待处理 / 全部忽略」时（只剩已忽略入口），这个按钮自己靠右 */
.sec-head > .todo-ignored-btn:first-of-type { margin-left: auto; }

.todo-ignored-list { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--c-border);
  display: flex; flex-direction: column; gap: 4px; }
.todo-ignored-row { display: flex; align-items: center; gap: 11px; padding: 6px 10px; margin: 0 -10px;
  border-radius: var(--radius-xs); color: var(--c-text-dim); font-size: var(--fs-13-5); }
.todo-ignored-row .todo-msg { flex: 1; min-width: 0; }

/* 忽略菜单 */
.todo-menu-mask { position: fixed; inset: 0; z-index: 59; }
.todo-menu { position: fixed; z-index: 60; width: 208px; box-sizing: border-box;
  padding: 5px; border-radius: var(--radius-sm); background: var(--c-surface-2);
  border: 1px solid var(--c-border-strong); box-shadow: var(--shadow-lg); }
.todo-menu button { display: block; width: 100%; padding: 8px 10px; border: none; border-radius: var(--radius-xs);
  background: none; color: var(--c-text); font-size: var(--fs-13); text-align: left; cursor: pointer; }
.todo-menu button:hover { background: var(--c-hover); }
.todo-menu .todo-menu-forever:hover { color: var(--c-danger); background: var(--c-danger-soft); }
.todo-menu-hint { margin: 6px 10px 4px; padding-top: 6px; border-top: 1px solid var(--c-border);
  font-size: var(--fs-12); color: var(--c-text-mute); }

/* S2 概览「运行状态」磁贴曾用 auto-fill：宽屏下第 5 条隐式轨道为空却仍占 200px，
   右侧留出约 180px 空白、视觉重心偏左。改为 auto-fit：空轨道塌缩为 0，4 个磁贴始终拉满整行。 */
.status { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
.st-tile { position: relative; display: grid; grid-template-columns: auto 1fr; grid-template-rows: auto auto;
           column-gap: 12px; align-items: center; padding: 14px 16px; border-radius: var(--radius-md);
           text-decoration: none; color: var(--c-text); border: 1px solid var(--c-border);
           background: var(--c-surface-2); transition: transform .15s ease, border-color .15s ease, box-shadow .15s ease; }
.st-tile:hover { transform: translateY(-2px); border-color: var(--c-border-strong); box-shadow: var(--shadow); }
.st-dot { position: absolute; top: 14px; right: 14px; width: 9px; height: 9px; border-radius: 50%; background: var(--c-text-dim); }
.st-dot.ok { background: var(--c-ok); }
.st-dot.warn { background: var(--c-warn); }
.st-dot.danger { background: var(--c-danger); }
.st-dot.muted { background: var(--c-border-strong); }
.st-ico { grid-row: 1 / span 2; width: 40px; height: 40px; border-radius: var(--radius-sm); display: grid; place-items: center;
          background: var(--c-primary-soft); color: var(--c-primary); }
.st-main { font-size: var(--fs-14); font-weight: 600; }
.st-sub { font-size: var(--fs-12-5); color: var(--c-text-dim); }

.info dl { margin: 0; display: flex; flex-direction: column; gap: 0; }
.info .row { display: flex; justify-content: space-between; padding: 9px 0; border-bottom: 1px solid var(--c-border); }
.info .row:last-child { border-bottom: none; }
.info dt { color: var(--c-text-dim); font-size: var(--fs-13); }
.info dd { margin: 0; font-size: var(--fs-13-5); font-weight: 500; }

.alerts ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.alerts li { display: flex; align-items: flex-start; gap: 9px; font-size: var(--fs-13-5); }
.a-lv { flex: none; font-size: var(--fs-12); padding: 1px 7px; border-radius: 999px; border: 1px solid var(--c-border); color: var(--c-text-dim); }
li:has(.dot.danger) .a-lv { color: var(--c-danger); border-color: var(--c-danger-soft); background: var(--c-danger-soft); }
li:has(.dot.warn) .a-lv { color: var(--c-warn); border-color: transparent; background: var(--c-warn-bg); }
li:has(.dot.ok) .a-lv { color: var(--c-ok); border-color: transparent; background: var(--c-ok-soft); }
.alerts .a-msg { flex: 1; }
.ok-state { display: flex; align-items: center; gap: 9px; color: var(--c-text-dim); font-size: var(--fs-13-5); }

/* ── 指标卡 hover 悬浮详情 ── */
.m-tip { position: fixed; z-index: 60; width: 250px; box-sizing: border-box;
  padding: 13px 15px 14px; border-radius: var(--radius-md); pointer-events: none;
  background: var(--c-surface-2); border: 1px solid var(--c-border-strong);
  box-shadow: var(--shadow-lg); opacity: 1; }
.mtip-enter-from, .mtip-leave-to { opacity: 0; }
.mtip-enter-active, .mtip-leave-active { transition: opacity .12s ease; }
.m-tip-head { display: flex; align-items: center; gap: 9px; margin-bottom: 10px; }
.m-tip .ico { width: 28px; height: 28px; border-radius: var(--radius-xs); display: grid; place-items: center; flex: none;
  background: color-mix(in srgb, var(--c-text-dim) 16%, transparent); color: var(--c-text-dim); }
.m-tip-label { font-size: var(--fs-13-5); font-weight: 600; color: var(--c-text); }
.m-tip .badge { margin-left: auto; flex: none; font-size: var(--fs-12); padding: 1px 8px;
  border-radius: 999px; border: 1px solid var(--c-border); color: var(--c-text-dim); background: transparent; white-space: nowrap; }
.m-tip-val { display: flex; align-items: baseline; gap: 5px; min-width: 0; margin-bottom: 11px;
  font-size: var(--fs-18); font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1; }
.m-tip-val .num { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.m-tip-val em { font-style: normal; font-size: var(--fs-12); color: var(--c-text-dim); font-weight: 500; white-space: nowrap; }
.m-tip-val .sub2 { margin-left: auto; font-size: var(--fs-12); color: var(--c-text-dim); font-weight: 500; white-space: nowrap; }
.m-tip-rows { margin: 0; display: flex; flex-direction: column; }
.m-tip-rows .row { display: flex; justify-content: space-between; gap: 12px; padding: 6px 0;
  border-top: 1px solid var(--c-border); font-size: var(--fs-12-5); }
.m-tip-rows .row:first-child { border-top: none; }
.m-tip-rows dt { color: var(--c-text-dim); white-space: nowrap; }
.m-tip-rows dd { margin: 0; font-weight: 500; color: var(--c-text); text-align: right; font-variant-numeric: tabular-nums; }
/* Top 5 进程（仅 CPU / 内存卡；能力缺失不渲染）：分隔 + 紧凑行 */
.m-tip-procs { margin-top: 11px; padding-top: 11px; border-top: 1px solid var(--c-border); }
.m-tip-procs-head { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 8px;
  font-size: var(--fs-12); font-weight: 600; color: var(--c-text-dim); }
.m-tip-procs-sub { font-size: var(--fs-12); font-weight: 500; color: var(--c-text-mute); }
.m-tip-procs-msg { margin: 0; font-size: var(--fs-12); color: var(--c-text-mute); }
.m-tip-procs-msg.err { color: var(--c-danger); }
.m-tip-procs-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
.m-tip-proc { display: flex; align-items: center; gap: 8px; font-size: var(--fs-12-5); }
.m-tip-proc .rank { flex: none; width: 15px; height: 15px; border-radius: var(--radius-chip); display: grid; place-items: center;
  font-size: var(--fs-12); font-weight: 700; color: var(--c-text-mute); background: var(--c-hover); }
.m-tip-proc .pname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--c-text); }
.m-tip-proc .pval { flex: none; font-variant-numeric: tabular-nums; font-weight: 600; color: var(--c-text-dim); }
/* ── 首启就绪检查清单（P1-10） ── */
.readiness.ready-warn { border-color: color-mix(in srgb, var(--c-warn) 35%, var(--c-border)); }
.readiness-count { margin-left: 4px; font-size: var(--fs-12); font-variant-numeric: tabular-nums; }
.readiness-toggle { margin-left: auto; }
.readiness-lead { margin: -2px 0 10px; font-size: var(--fs-12); }
.readiness-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.readiness-item { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 8px 0; border-top: 1px dashed var(--c-border); }
.readiness-item:first-child { border-top: none; padding-top: 0; }
.readiness-row { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; min-width: 0; }
.readiness-row input[type="checkbox"] { margin-top: 3px; flex-shrink: 0; }
.readiness-row input[type="checkbox"]:disabled { cursor: not-allowed; }
.readiness-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.readiness-label { font-size: var(--fs-13); color: var(--c-text); line-height: 1.45; }
.readiness-hint { font-size: var(--fs-12); line-height: 1.45; }
.readiness-detected { font-size: var(--fs-12); color: var(--c-primary); }
.readiness-link { font-size: var(--fs-12); white-space: nowrap; flex-shrink: 0; text-decoration: none; }
.readiness-link:hover { color: var(--c-primary); }

/* tone → 图标色 + 状态徽标色（与 MetricCard 同源 token，随主题切换） */
.m-tip.tone-primary .ico { background: var(--c-primary-soft); color: var(--c-primary); }
.m-tip.tone-primary .badge { color: var(--c-primary); border-color: var(--c-primary-soft); background: var(--c-primary-soft); }
.m-tip.tone-cyan .ico { background: color-mix(in srgb, var(--c-cyan) 14%, transparent); color: var(--c-cyan); }
.m-tip.tone-cyan .badge { color: var(--c-cyan); border-color: color-mix(in srgb, var(--c-cyan) 30%, transparent); background: color-mix(in srgb, var(--c-cyan) 12%, transparent); }
.m-tip.tone-ok .ico { background: var(--c-ok-soft); color: var(--c-ok); }
.m-tip.tone-ok .badge { color: var(--c-ok); border-color: var(--c-ok-soft); background: var(--c-ok-soft); }
.m-tip.tone-warn .ico { background: var(--c-warn-bg); color: var(--c-warn); }
.m-tip.tone-warn .badge { color: var(--c-warn); border-color: var(--c-warn-bg); background: var(--c-warn-bg); }
.m-tip.tone-danger .ico { background: var(--c-danger-soft); color: var(--c-danger); }
.m-tip.tone-danger .badge { color: var(--c-danger); border-color: var(--c-danger-soft); background: var(--c-danger-soft); }
.m-tip.tone-hot .ico { background: color-mix(in srgb, var(--chart-hot) 18%, transparent); color: var(--chart-hot); }
.m-tip.tone-hot .badge { color: var(--chart-hot); border-color: color-mix(in srgb, var(--chart-hot) 30%, transparent); background: color-mix(in srgb, var(--chart-hot) 16%, transparent); }
.m-tip.tone-cpu .ico { background: color-mix(in srgb, var(--chart-cpu) 18%, transparent); color: var(--chart-cpu); }
.m-tip.tone-cpu .badge { color: var(--chart-cpu); border-color: color-mix(in srgb, var(--chart-cpu) 30%, transparent); background: color-mix(in srgb, var(--chart-cpu) 16%, transparent); }
.m-tip.tone-load .ico { background: color-mix(in srgb, var(--chart-load) 18%, transparent); color: var(--chart-load); }
.m-tip.tone-load .badge { color: var(--chart-load); border-color: color-mix(in srgb, var(--chart-load) 30%, transparent); background: color-mix(in srgb, var(--chart-load) 16%, transparent); }
.m-tip.tone-neutral .ico { background: color-mix(in srgb, var(--c-text-dim) 16%, transparent); color: var(--c-text-dim); }
</style>
