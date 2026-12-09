/**
 * 概览页指标卡布局（顺序/显隐/拖拽）状态。
 *
 * 从 DashboardView 抽离：把偏好加载/保存/拖拽排序与页面渲染解耦，
 * 作为大视图拆分样板（行为保持不变）。
 */
import { computed, ref, type Ref } from 'vue'
import { api } from '@/api/client'
import { API } from '@/api/endpoints'
import type { MetricItem } from '@/components/MetricHeader.vue'
import { toast, toastError } from '@/composables/useToast'

export type CardPref = { id: string; visible: boolean }

export function useDashboardLayout(options: {
  canLayout: Ref<boolean>
  cards: () => MetricItem[]
  onBeforeDrag?: () => void
}) {
  const layout = ref<CardPref[] | null>(null)
  const layoutOpen = ref(false)
  const dragId = ref<string | null>(null)

  const shownCards = computed<MetricItem[]>(() => {
    const prefs = layout.value
    const all = options.cards()
    if (!prefs?.length) return all
    const byId = new Map(all.map(c => [c.id as string, c]))
    const out: MetricItem[] = []
    for (const p of prefs) {
      const c = byId.get(p.id)
      if (c && p.visible) out.push(c)
    }
    for (const c of all) {
      if (!prefs.some(p => p.id === c.id)) out.push(c)
    }
    return out
  })

  async function loadLayout() {
    try {
      const r = await api.get<{ cards?: CardPref[] }>(API.settings.dashboard())
      if (r?.cards?.length) layout.value = r.cards
    } catch { /* 布局读取失败用默认顺序，不影响概览渲染 */ }
  }

  async function saveLayout(next: CardPref[]) {
    try {
      const r = await api.put<{ cards?: CardPref[] }>(API.settings.dashboard(), { cards: next })
      if (r?.cards?.length) layout.value = r.cards
      toast('卡片布局已保存')
    } catch (e) {
      toastError(e, 'warn')
    }
  }

  /** 拖拽/勾选的底稿：尚无已存布局时以当前默认顺序为准 */
  function ensureLayout(): CardPref[] {
    return layout.value ?? options.cards().map(c => ({ id: c.id as string, visible: true }))
  }

  function toggleCard(id: string) {
    const arr = ensureLayout().map(c => ({ ...c, visible: c.id === id ? !c.visible : c.visible }))
    // 后端也会 400；前端先拦一道给出人话
    if (!arr.some(c => c.visible)) { toast('至少保留一张可见卡片', 'warn'); return }
    layout.value = arr
    void saveLayout(arr)
  }

  function onDragStart(id: string, e: DragEvent) {
    if (!options.canLayout.value) return
    options.onBeforeDrag?.()
    dragId.value = id
    if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id) }
  }

  /** 卡片排序唯一出口：拖拽落下与键盘 Alt+←/→ 共用，避免两套逻辑漂移。 */
  function reorderCard(from: string, to: string) {
    if (!options.canLayout.value || from === to) return
    const arr = ensureLayout().slice()
    const fi = arr.findIndex(c => c.id === from)
    const ti = arr.findIndex(c => c.id === to)
    if (fi < 0 || ti < 0) return
    const [moved] = arr.splice(fi, 1)
    arr.splice(ti, 0, moved)
    layout.value = arr
    void saveLayout(arr)
  }

  function onDropOn(id: string) {
    const from = dragId.value
    dragId.value = null
    if (!from) return
    reorderCard(from, id)
  }

  /** 键盘替代拖拽：卡片获得焦点后 Alt+←/→ 与相邻卡片换位（keyed v-for 移动节点，焦点自然跟随）。 */
  function onCardKeydown(id: string, e: KeyboardEvent) {
    if (!options.canLayout.value || !e.altKey) return
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const visible = shownCards.value
    const i = visible.findIndex(c => c.id === id)
    if (i < 0) return
    const j = e.key === 'ArrowLeft' ? i - 1 : i + 1
    if (j < 0 || j >= visible.length) return
    e.preventDefault()
    options.onBeforeDrag?.()
    reorderCard(id, visible[j].id as string)
  }

  return {
    layout, layoutOpen, dragId, shownCards,
    loadLayout, saveLayout, ensureLayout, toggleCard,
    onDragStart, onDropOn, onCardKeydown,
  }
}
