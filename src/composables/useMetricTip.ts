/**
 * 指标卡 hover 悬浮详情 + Top 5 进程。
 *
 * 从 DashboardView 抽出的是「一次悬停要做什么」：算详情、定位浮层、按能力拉
 * 对应进程。视图只保留模板与卡片事件。
 *
 * 三条静默故障边界：
 *  - 拖拽 / 布局弹窗打开时不得弹浮层（会和拖拽排序、弹窗焦点打架）；
 *  - 浮层 position: fixed 并按视口夹紧 / 上下翻转，绝不溢出屏幕；
 *  - 悬停切卡后，在途进程响应不得覆盖新卡（用 tipProcSort 判归属）。
 *
 * ⚠ 第四条（2026-12-28）：悬停期间只记「当前是哪张卡」，**不快照卡面与详情**。
 * SSE / 10s 轮询每帧都会换 ov，若把 card/detail 存成普通 ref，浮层就永远停在
 * 首次 hover 的读数上，出现「卡片 2%、弹窗 1%」。卡面取自 overviewCards（与
 * 卡片渲染同源），详情取自 cardDetailFor，两者都从 ov 派生，随指标实时同步。
 */
import { computed, ref, watch, type Ref } from 'vue'
import { api, errorText, isUnsupported } from '@/api/client'
import { API } from '@/api/endpoints'
import type { ProcessInfo } from '@/api/types'
import type { MetricItem } from '@/components/MetricHeader.vue'
import {
  cardDetailFor, fmtMem, overviewCards,
  type DashboardCard, type Overview, type TipDetail,
} from './dashboardMetrics'

export interface MetricTipDeps {
  ov: Ref<Overview | null>
  /** 是否支持进程列表能力（缺失时整段不渲染，不造假数据） */
  processSupported: () => boolean
  /** 拖拽中 / 布局弹窗打开时禁止弹浮层 */
  blocked: () => boolean
}

export function useMetricTip(deps: MetricTipDeps) {
  // ── 指标卡 hover 悬浮详情：单例浮层，Teleport 到 body ──
  // 设计要点：
  // 1. 避免祖先 transform/backdrop-filter 把浮层裁成小盒；
  // 2. position: fixed + 卡片 getBoundingClientRect() 定位，上方空间不足且下方充裕时翻到下方，
  //    水平方向按视口夹紧，绝不溢出屏幕；
  // 3. pointer-events: none——浮层永不抢 hover，鼠标移出卡片即隐藏，无闪烁/卡死；
  // 4. TIP_H 仅用于翻转判定（预估高度），无需实测，避免测量导致的定位跳动；
  // 5. 只有 tipCardId 是「状态」，tipCard / tipDetail 是 ov 的派生值（见文件头第四条）。
  const tipCardId = ref<string | null>(null)
  /** 与页面上渲染的卡同源：shownCards 是 overviewCards(ov) 的顺序/显隐视图，按 id 取即可。 */
  const tipCard = computed<DashboardCard | null>(() => {
    const id = tipCardId.value
    if (!id || !deps.ov.value) return null
    return overviewCards(deps.ov.value).find(c => c.id === id) ?? null
  })
  /** 状态徽标 / 语义色 / 各行读数同样随 ov 走，不能停在 hover 那一刻。 */
  const tipDetail = computed<TipDetail | null>(() =>
    tipCardId.value ? cardDetailFor(deps.ov.value, tipCardId.value) : null)
  const tipStyle = ref<Record<string, string>>({})
  const tipVisible = ref(false)
  const TIP_W = 250
  const TIP_H = 190

  function showTip(card: MetricItem, e: Event) {
    // 拖拽中或布局弹窗打开时不弹浮层（避免与拖拽排序 / 弹窗焦点冲突）
    if (deps.blocked()) return
    // 数据未到 / 无 id / 不支持该卡详情时不弹空浮层（与派生值同一判据）
    if (!card.id || !cardDetailFor(deps.ov.value, card.id)) return
    // 顶部进程：仅 CPU / 内存卡，且环境支持进程列表能力时（能力缺失整段不渲染，不造假数据）
    const sort = card.id === 'cpu' ? 'cpu' : card.id === 'mem' ? 'mem' : null
    tipProcSort.value = sort
    tipProcs.value = []
    tipProcErr.value = ''
    tipProcLoading.value = false
    if (sort && deps.processSupported()) void loadTopProcs(sort)
    const target = e.currentTarget as HTMLElement
    const rect = target.getBoundingClientRect()
    const vw = window.innerWidth, vh = window.innerHeight
    let left = rect.left + rect.width / 2 - TIP_W / 2
    left = Math.max(8, Math.min(left, vw - TIP_W - 8))
    const roomAbove = rect.top - TIP_H - 10 > 8
    const roomBelow = rect.bottom + TIP_H + 10 < vh - 8
    // 默认优先浮于卡片上方（不挡下方「运行状态」区）；上方不足且下方充裕时翻到下方
    let top: number, tf: string
    if (roomAbove || !roomBelow) { top = rect.top; tf = 'translateY(calc(-100% - 10px))' }
    else { top = rect.bottom; tf = 'translateY(10px)' }
    tipCardId.value = card.id
    tipStyle.value = { left: left + 'px', top: top + 'px', transform: tf }
    tipVisible.value = true
  }
  function hideTip() {
    tipVisible.value = false
    tipProcSort.value = null // 收起时复位，下次 hover 重新判定（缓存仍保留，重复 hover 即时出）
    tipCardId.value = null   // 浮层收起后不再订阅指标，也避免下次 hover 前残留旧卡
  }

  // ── hover 顶部进程（仅 CPU / 内存卡）：后端 /processes 支持 sort+limit 服务端取 Top N ──
  // 懒加载 + 5s TTL 缓存：避免每次悬停都打 /processes（实测单程 ~40ms / 75KB），重复悬停即时出；
  // 过期后下次 hover 再拉。能力缺失时整段不渲染（不造假数据，与仪表盘其余纪律一致）。
  const tipProcSort = ref<'cpu' | 'mem' | null>(null)
  const tipProcs = ref<ProcessInfo[]>([])
  const tipProcLoading = ref(false)
  const tipProcErr = ref('')
  const PROC_TTL = 5000
  const procCache = new Map<'cpu' | 'mem', { ts: number; data: ProcessInfo[] }>()
  /** 在途请求去重：SSE 帧可能比 /processes 响应快，避免同一 sort 并发重复拉取 */
  const procInflight = new Set<'cpu' | 'mem'>()

  async function loadTopProcs(sort: 'cpu' | 'mem') {
    const cached = procCache.get(sort)
    const now = Date.now()
    const current = () => tipProcSort.value === sort
    if (cached && now - cached.ts < PROC_TTL) {
      if (current()) {
        tipProcs.value = cached.data
        tipProcLoading.value = false
      }
      return
    }
    // 无感刷新：过期缓存也先展示旧列表，不在后台刷新期间切回「加载中…」占位
    // （占位会卸载列表并改变浮层高度，锚定底部的浮层会整块跳动）。
    if (current() && cached) {
      tipProcs.value = cached.data
      tipProcLoading.value = false
    }
    if (procInflight.has(sort)) return
    procInflight.add(sort)
    // 只有当前卡从未拿到过任何数据时才显示加载态
    if (current()) {
      if (!tipProcs.value.length) tipProcLoading.value = true
      tipProcErr.value = ''
    }
    try {
      const r = await api.get<ProcessInfo[]>(API.processes.list(), { params: { sort, limit: 5 } })
      const data = (r ?? []).slice(0, 5)
      procCache.set(sort, { ts: now, data })
      // 仅在仍展示该 sort 时回填：避免 hover 切卡后旧请求覆盖新卡数据
      if (current()) {
        tipProcs.value = data
        tipProcErr.value = ''
        tipProcLoading.value = false
      }
    } catch (e) {
      if (current()) {
        tipProcLoading.value = false
        // 后台刷新失败：已有列表保留旧数据，不把整段替换成错误文案
        if (!tipProcs.value.length) {
          tipProcErr.value = isUnsupported(e) ? '当前环境不支持进程管理' : errorText(e)
        }
      }
    } finally {
      procInflight.delete(sort)
    }
  }

  // 悬停期间 Top 5 进程也跟着指标刷新：缓存 5s TTL 内复用，过期后由下一帧指标
  // 补拉一次——不会随 SSE 每帧打接口；hideTip 后 tipProcSort=null 立即停止。
  // 过期缓存先展示旧列表再后台替换，刷新期间不切「加载中…」占位（无感刷新）。
  watch(deps.ov, () => {
    const sort = tipProcSort.value
    if (tipVisible.value && sort && deps.processSupported()) void loadTopProcs(sort)
  })

  return {
    tipCard, tipDetail, tipStyle, tipVisible,
    showTip, hideTip,
    tipProcSort, tipProcs, tipProcLoading, tipProcErr,
    fmtMem,
  }
}
