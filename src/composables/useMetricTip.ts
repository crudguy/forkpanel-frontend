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
 */
import { ref, type Ref } from 'vue'
import { api, errorText, isUnsupported } from '@/api/client'
import { API } from '@/api/endpoints'
import type { ProcessInfo } from '@/api/types'
import type { MetricItem } from '@/components/MetricHeader.vue'
import { cardDetailFor, fmtMem, type Overview, type TipDetail } from './dashboardMetrics'

export interface MetricTipDeps {
  ov: Ref<Overview | null>
  /** 当前是否轮询档（只影响详情里的「刷新方式」文案） */
  pollingMode: () => boolean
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
  // 4. TIP_H 仅用于翻转判定（预估高度），无需实测，避免测量导致的定位跳动。
  const tipCard = ref<MetricItem | null>(null)
  const tipDetail = ref<TipDetail | null>(null)
  const tipStyle = ref<Record<string, string>>({})
  const tipVisible = ref(false)
  const TIP_W = 250
  const TIP_H = 190

  function showTip(card: MetricItem, e: Event) {
    // 拖拽中或布局弹窗打开时不弹浮层（避免与拖拽排序 / 弹窗焦点冲突）
    if (deps.blocked()) return
    const detail = cardDetailFor(deps.ov.value, card.id, deps.pollingMode())
    if (!detail) return
    // 顶部进程：仅 CPU / 内存卡，且环境支持进程列表能力时（能力缺失整段不渲染，不造假数据）
    const sort = card.id === 'cpu' ? 'cpu' : card.id === 'mem' ? 'mem' : null
    tipProcSort.value = sort
    tipProcs.value = []
    tipProcErr.value = ''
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
    tipCard.value = card
    tipDetail.value = detail
    tipStyle.value = { left: left + 'px', top: top + 'px', transform: tf }
    tipVisible.value = true
  }
  function hideTip() {
    tipVisible.value = false
    tipProcSort.value = null // 收起时复位，下次 hover 重新判定（缓存仍保留，重复 hover 即时出）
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

  async function loadTopProcs(sort: 'cpu' | 'mem') {
    const cached = procCache.get(sort)
    const now = Date.now()
    if (cached && now - cached.ts < PROC_TTL) {
      tipProcs.value = cached.data
      tipProcLoading.value = false
      return
    }
    tipProcLoading.value = true
    tipProcErr.value = ''
    try {
      const r = await api.get<ProcessInfo[]>(API.processes.list(), { params: { sort, limit: 5 } })
      const data = (r ?? []).slice(0, 5)
      procCache.set(sort, { ts: now, data })
      // 仅在仍展示该 sort 时回填：避免 hover 切卡后旧请求覆盖新卡数据
      if (tipProcSort.value === sort) tipProcs.value = data
      tipProcLoading.value = false
    } catch (e) {
      if (tipProcSort.value === sort) {
        tipProcErr.value = isUnsupported(e) ? '当前环境不支持进程管理' : errorText(e)
        tipProcLoading.value = false
      }
    }
  }

  return {
    tipCard, tipDetail, tipStyle, tipVisible,
    showTip, hideTip,
    tipProcSort, tipProcs, tipProcLoading, tipProcErr,
    fmtMem,
  }
}
