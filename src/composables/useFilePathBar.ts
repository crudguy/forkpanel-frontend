/**
 * 文件页路径栏的编辑态（从 FilesView 抽离）。
 *
 * 显示态是可点的面包屑（逐级进入），点右侧 ✎ 切成输入框：
 * - 绝对路径直接跳转，相对路径按**当前目录**解析（`resolveTypedPath`）；
 * - 授权范围外的路径不导航，只把原因写进页面错误条；
 * - 空输入 = 取消，不把「没改」误当成「跳到根」。
 *
 * `..` 不在前端解析：越界/穿越由后端沙箱拒绝，`load()` 的错误条会如实显示。
 */
import { nextTick, ref, type Ref } from 'vue'
import { resolveTypedPath } from '@/composables/filePath'

export interface FilePathBarDeps {
  /** 当前标签的规范路径（只读 getter） */
  currentPath: () => string
  /** 目录白名单判定（与 goto / up / enter 共用同一道门） */
  isAllowed: (p: string) => boolean
  /** 页面级错误条 */
  error: Ref<string>
  /** 跳转（视图的 load，独占「改路径」动作） */
  navigate: (p: string) => void
}

export function useFilePathBar({ currentPath, isAllowed, error, navigate }: FilePathBarDeps) {
  const pathEditing = ref(false)
  const pathDraft = ref('')
  const pathInput = ref<HTMLInputElement | null>(null)

  function beginPathEdit() {
    pathDraft.value = currentPath()
    pathEditing.value = true
    void nextTick(() => { pathInput.value?.focus(); pathInput.value?.select() })
  }

  function cancelPathEdit() { pathEditing.value = false }

  function commitPathEdit() {
    pathEditing.value = false
    if (!pathDraft.value.trim()) return
    const p = resolveTypedPath(pathDraft.value, currentPath())
    if (!isAllowed(p)) {
      error.value = `路径不在授权范围内：${p}`
      return
    }
    if (p !== currentPath()) navigate(p)
  }

  return { pathEditing, pathDraft, pathInput, beginPathEdit, cancelPathEdit, commitPathEdit }
}
