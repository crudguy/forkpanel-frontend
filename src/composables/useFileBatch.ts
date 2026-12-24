/**
 * 文件页的批量选择 / 批量动作（从 FilesView 抽离）。
 *
 * 三条容易静默出错的语义：
 * 1. **作用域只认当前页**：全选、计数、执行都同源于 `pageRows`。按整个筛选集勾选
 *    会让用户删掉自己在别的页上从没核对过的文件。
 * 2. **翻页/换目录/改筛选即清空选择**：不留跨页的隐形已选项。
 * 3. **可见项才可勾**：受保护条目（sensitive）不参与选择与批量。
 */
import { computed, ref, watch, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { toast } from '@/composables/useToast'
import type { FileEntry } from '@/composables/useFileTabs'

export type BatchOp = 'trash' | 'move' | 'copy'

interface ActionItem { path: string; ok: boolean; error?: string | null }
interface ActionResp { op: string; results: ActionItem[]; ok_count: number; fail_count: number }

/** 统一输入弹窗的载荷（与 FilesView 的 ask ref 同构）。 */
export interface FileAsk {
  title: string
  label: string
  value: string
  placeholder?: string
  okText?: string
  /** 权限弹窗专用：在通用输入弹窗里渲染可视化勾选矩阵 */
  kind?: 'chmod'
  validate?: (v: string) => string | null
  onOk: (v: string) => void | Promise<void>
}

export function useFileBatch(opts: {
  /** 当前页渲染出来的行（批量作用域的唯一来源） */
  pageRows: Ref<FileEntry[]>
  /** 当前标签的已选项（存条目名，当前目录内唯一） */
  selected: Ref<Set<string>>
  currentPath: () => string
  full: (name: string) => string
  /** 统一输入弹窗（移动/复制的目标目录） */
  ask: Ref<FileAsk | null>
  reload: () => Promise<void>
  /** 返回即清空选择的依赖值（页码 / 每页条数 / 路径 / 筛选词） */
  resetSources: () => unknown[]
}) {
  const pageSelectable = computed(() => opts.pageRows.value.filter(e => !e.sensitive))
  const allChecked = computed({
    get: () => pageSelectable.value.length > 0 &&
      pageSelectable.value.every(e => opts.selected.value.has(e.name)),
    set: (v: boolean) => {
      if (!v) { opts.selected.value = new Set(); return }
      // 勾「全选」= 选中本页全部可选项（**替换**而非并集）：本页之外的选择已在翻页时
      // 清空，这里再并集只会把上一页的残留又悄悄带回来。
      opts.selected.value = new Set(pageSelectable.value.map(e => e.name))
    },
  })

  function toggle(e: FileEntry) {
    if (e.sensitive) return
    const s = new Set(opts.selected.value)
    s.has(e.name) ? s.delete(e.name) : s.add(e.name)
    opts.selected.value = s
  }

  // 批量动作的作用范围只认**当前页**：与 allChecked 同源于 pageRows（check-bulk-scope 的
  // 「判定/写入/计数三者同源」）。分页/换目录/改筛选后清空选择，不留下跨页的隐形已选项。
  const selectedEntries = computed(() =>
    opts.pageRows.value.filter(e => opts.selected.value.has(e.name)))
  watch(opts.resetSources, () => { opts.selected.value = new Set() })

  const confirmBatchDel = ref(false)
  const batchBusy = ref(false)
  const batchErr = ref('')

  function runBatch(op: BatchOp) {
    const paths = selectedEntries.value.map(e => opts.full(e.name))
    if (!paths.length || batchBusy.value) return
    batchErr.value = ''
    if (op !== 'trash') {
      // 目标目录改走统一弹窗（审计 U5：替代 window.prompt）
      opts.ask.value = {
        title: op === 'move' ? '移动到…' : '复制到…',
        label: `目标目录（${op === 'move' ? '移动' : '复制'}到该目录下，同名跳过）`,
        value: opts.currentPath(), okText: op === 'move' ? '移动' : '复制',
        validate: (v) => (!v.trim() ? '目标目录不能为空' : null),
        onOk: (dest) => execBatch(op, paths, dest),
      }
      return
    }
    void execBatch(op, paths)
  }

  async function execBatch(op: BatchOp, paths: string[], dest?: string) {
    batchBusy.value = true
    try {
      const r = await api.post<ActionResp>(API.files.action(), { op, paths, dest })
      if (r.fail_count > 0) {
        batchErr.value = `${op} 完成：成功 ${r.ok_count}，失败 ${r.fail_count} — ` +
          r.results.filter(x => !x.ok).slice(0, 3).map(x => `${x.path}: ${x.error}`).join('；')
      }
      if (op === 'trash' && r.ok_count > 0) {
        toast(`已移入回收站（${r.ok_count} 项），可在回收站恢复`)
      }
      opts.selected.value = new Set()
      await opts.reload()
    } catch (e) { batchErr.value = errorText(e) }
    finally { batchBusy.value = false }
  }

  return {
    pageSelectable, allChecked, toggle, selectedEntries,
    /** 模板里用它与 selected 同义（已是代理）。 */
    selectedSet: opts.selected,
    confirmBatchDel, batchBusy, batchErr,
    runBatch, execBatch,
  }
}
