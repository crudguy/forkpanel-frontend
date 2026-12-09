/**
 * 文件页的多标签目录状态（从 FilesView 抽离）。
 *
 * 每个标签持有一份独立的目录视图状态；顶层 ref 全部代理到当前激活标签，既让既有
 * 逻辑零改动，又保证切标签时路径 / 勾选 / 排序 / 过滤互不串。
 *
 * 两处必须由调用方提供的能力：
 * - `isAllowed`：白名单判定（所有会改目录的入口共用同一道门，少接一个就会把用户
 *   送到 50001 的页面且面包屑还停在旧目录）；
 * - `reload`：拉取目录。打开新标签必须走**无参**重载（读响应式 activeTab），
 *   否则给原始对象赋值不触发响应式，新标签会停在空目录。
 */
import { computed, ref } from 'vue'
import type { SortDir } from '@/composables/useTableControls'

export interface FileEntry {
  name: string; kind: 'dir' | 'file' | 'symlink' | 'other'
  size: number; mode: string | null; owner: string | null
  modified: number; sensitive: boolean
}

/** 单个文件标签：一份独立的目录视图状态。 */
export interface FileTab {
  id: string
  path: string
  entries: FileEntry[]
  loading: boolean
  error: string
  truncated: boolean
  selected: Set<string>
  sortBy: 'name' | 'size' | 'modified'
  /** 升/降序：每标签独立（与 sortBy 同一份状态，切标签互不串） */
  sortDir: SortDir
  showHidden: boolean
  /** 该标签独立的请求序号：切标签 / 连点刷新时先到的结果不会覆盖后发的 */
  seq: number
  /** 该标签的目录内筛选词（本地筛，不走后端）。**必须每标签一份**：
   *  存在全局单 ref 里时，两个标签处在不同目录会互相串——A 标签筛着 "log"，
   *  切到 B 标签发现 B 也被筛没了（实测过）。其余状态本就每标签一份，它没理由例外。 */
  filter: string
}

export function makeTab(path: string, id?: string): FileTab {
  return {
    id: id ?? `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    path, entries: [], loading: false, error: '', truncated: false,
    selected: new Set(), sortBy: 'name', sortDir: 'asc', showHidden: false, seq: 0, filter: '',
  }
}

export function useFileTabs(opts: {
  /** 默认落点：空白名单 = `/`，否则白名单第一个目录（与后端 resolve_impl 同语义）。 */
  defaultRoot: () => string
  /** 目录白名单判定；所有会改变当前目录的入口共用。 */
  isAllowed: (p: string) => boolean
  /** 重新拉取当前目录（无参，读响应式 activeTab）。 */
  reload: () => void | Promise<void>
  /** 切 / 关标签时收起指向旧目录的浮层，避免保存/删除落到错目录。 */
  onDeactivate: () => void
}) {
  const tabs = ref<FileTab[]>([makeTab(opts.defaultRoot())])
  const activeId = ref(tabs.value[0].id)
  const activeTab = computed<FileTab>(() =>
    tabs.value.find((t) => t.id === activeId.value) ?? tabs.value[0])

  /** 顶层 ref 全部代理到当前激活标签。 */
  const path = computed({ get: () => activeTab.value.path, set: (v) => { activeTab.value.path = v } })
  const entries = computed({ get: () => activeTab.value.entries, set: (v) => { activeTab.value.entries = v } })
  const truncated = computed({ get: () => activeTab.value.truncated, set: (v) => { activeTab.value.truncated = v } })
  const loading = computed({ get: () => activeTab.value.loading, set: (v) => { activeTab.value.loading = v } })
  const error = computed({ get: () => activeTab.value.error, set: (v) => { activeTab.value.error = v } })
  const selected = computed({ get: () => activeTab.value.selected, set: (v) => { activeTab.value.selected = v } })
  const sortBy = computed({ get: () => activeTab.value.sortBy, set: (v) => { activeTab.value.sortBy = v } })
  const sortDir = computed({ get: () => activeTab.value.sortDir, set: (v) => { activeTab.value.sortDir = v } })
  const showHidden = computed({ get: () => activeTab.value.showHidden, set: (v) => { activeTab.value.showHidden = v } })
  /** 当前标签的过滤串（本地筛选，不走后端——见 composables/fileFilter.ts）。 */
  const filterQuery = computed({
    get: () => activeTab.value.filter,
    set: (v: string) => { activeTab.value.filter = v },
  })

  /** 新建标签：以当前目录为起点；若它已越界（错误态），回落到默认授权根。 */
  function openTab() {
    const base = opts.isAllowed(activeTab.value.path) ? activeTab.value.path : opts.defaultRoot()
    const t = makeTab(base)
    tabs.value.push(t)
    activeId.value = t.id
    // 必须走无参重载（读响应式代理）——若传原始对象 t，对其 entries/loading 的赋值
    // 不会触发响应式，新标签会停在「空目录」空态直到手动刷新。
    // 新标签的 path 与当前标签相同，故不会触发 pathChanged，也就不会清空查询。
    void opts.reload()
  }

  function switchTab(id: string) {
    if (id === activeId.value) return
    activeId.value = id
    opts.onDeactivate()
  }

  function closeTab(id: string) {
    if (tabs.value.length <= 1) return // 至少保留一个标签
    const idx = tabs.value.findIndex((t) => t.id === id)
    if (idx < 0) return
    const wasActive = id === activeId.value
    tabs.value.splice(idx, 1)
    if (wasActive) {
      activeId.value = tabs.value[Math.max(0, idx - 1)].id
      opts.onDeactivate()
    }
  }

  function setShowHidden(v: boolean) {
    showHidden.value = v
    void opts.reload()
  }

  return {
    tabs, activeId, activeTab,
    path, entries, truncated, loading, error, selected, sortBy, sortDir, showHidden, filterQuery,
    openTab, switchTab, closeTab, setShowHidden,
  }
}
