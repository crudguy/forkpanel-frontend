/**
 * 文件在线编辑器：打开（读取）+ 保存（写回）（从 FilesView.vue 抽离）。
 *
 * 这是文件页 bug 密度最高的一块，抽出来是为了让下面四条教训有真单测钉住，
 * 而不是只活在视图注释里：
 * 1. `/files/write` 契约只注册 PUT——曾写成 api.post，浏览器发 POST 得 405，
 *    而文案只显示「请求失败」，前端错了一整版无人发现（后端 e2e 用 put 故全绿）。
 * 2. 后端按 2MB 截断读取；`has_more` 为真时写回会用前半截覆盖原文件——
 *    唯一会造成不可逆数据丢失的口子，必须拦死。
 * 3. 打开是异步的：先点 A 再点 B，A 的慢响应不能把编辑器写成 A 的内容（保存会写错文件）。
 * 4. 写回带 `expect_mtime` 乐观锁，别人改过则后端拒绝覆盖。
 *
 * 视图持有页面级 `error` / 当前路径 / 写权限（能力门控守卫钉在视图里），
 * 这里只通过只读 getter 取值，不反向依赖视图。
 */
import { computed, ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { joinPath } from '@/composables/filePath'
import { toast } from '@/composables/useToast'
import type { FileEntry } from '@/composables/useFileTabs'

export interface FileEditState {
  /** 唯一标识 = 规范完整路径（同文件重复打开复用同一标签） */
  id: string
  dir: string
  name: string
  content: string
  /** 打开时的原文：判断是否有未保存修改（脏标记 / 关闭确认） */
  original: string
  mtime: number
  hasMore: boolean
}

export interface FileEditorDeps {
  /** 页面级错误条（读取/保存失败都落这里） */
  error: Ref<string>
  /** 当前标签的规范路径（只读，视图的 path ref 不交出来） */
  currentPath: () => string
  /** 写权限（RBAC + 能力位，视图持有） */
  canWrite: () => boolean
  /** 保存成功后重拉列表（视图的 load） */
  reload: () => void
}

export function useFileEditor({ error, currentPath, canWrite, reload }: FileEditorDeps) {
  /** 已打开的文件标签（每项携带自己的 dir，切目录页签后保存仍落到原目录） */
  const tabs = ref<FileEditState[]>([])
  const activeId = ref<string | null>(null)
  const editing = computed<FileEditState | null>(() =>
    tabs.value.find((t) => t.id === activeId.value) ?? null)
  /** 弹窗内的错误：弹窗遮住页面级 error，保存失败等必须就地显示 */
  const editError = ref('')
  /** 窗口态：最小化保留标签会话（可继续打开其他文件成多标签），最大化占满视口 */
  const minimized = ref(false)
  const maximized = ref(false)

  // 打开序号：取消（关闭会话）与每次新开都会 +1，慢响应回来时序号已变就丢弃。
  let openSeq = 0
  function cancelOpen() {
    ++openSeq
    editError.value = ''
    tabs.value = []
    activeId.value = null
    minimized.value = false
    maximized.value = false
  }

  async function open(e: FileEntry) {
    if (e.sensitive) { error.value = '该文件受保护，不可通过面板读取'; return }
    const dir = currentPath()
    const id = joinPath(dir, e.name)
    // 同一文件已打开：直接切到该标签，不重复读取，也不丢已有改动
    const opened = tabs.value.find((t) => t.id === id)
    if (opened) {
      activeId.value = id
      minimized.value = false
      editError.value = ''
      return
    }
    const seq = ++openSeq
    editError.value = ''
    try {
      const r = await api.get<{
        content: string | null
        binary: boolean
        size: number
        has_more: boolean
      }>(API.files.read(), { params: { path: id } })
      if (seq !== openSeq) return
      if (r.binary) { error.value = '二进制文件不支持在线编辑'; return }
      // has_more 为真说明后端按 2MB 上限截断了：完整文件比这大，编辑框里只有前半截。
      // 允许打开查看，但 save 会拒绝写回（见下方 hasMore 判据）。
      const content = r.content ?? ''
      if (!tabs.value.some((t) => t.id === id)) {
        tabs.value.push({
          id, dir, name: e.name, content, original: content,
          mtime: e.modified, hasMore: r.has_more,
        })
      }
      activeId.value = id
      // 最小化状态下打开其他文件：恢复窗口显示新标签（旧标签仍在标签栏里）
      minimized.value = false
    } catch (err) { if (seq === openSeq) error.value = errorText(err) }
  }

  function closeTab(id: string) {
    const i = tabs.value.findIndex((t) => t.id === id)
    if (i < 0) return
    tabs.value.splice(i, 1)
    if (activeId.value === id) {
      const next = tabs.value[Math.min(i, tabs.value.length - 1)]
      activeId.value = next ? next.id : null
    }
    editError.value = ''
    if (!tabs.value.length) { minimized.value = false; maximized.value = false }
  }

  function activate(id: string) {
    if (!tabs.value.some((t) => t.id === id)) return
    if (activeId.value !== id) editError.value = ''
    activeId.value = id
    minimized.value = false
  }

  function minimize() { if (tabs.value.length) minimized.value = true }
  function restore() { if (tabs.value.length) minimized.value = false }
  function toggleMaximize() { if (tabs.value.length) maximized.value = !maximized.value }

  async function save() {
    const tab = editing.value
    if (!tab) return
    // 只读账号：编辑器已只读化、保存钮已置灰，这里再兜一道，防止绕过按钮直接调用
    if (!canWrite()) { editError.value = '当前账号无文件写入权限，保存已阻止'; return }
    // 截断预览严禁写回：否则覆盖原文件即丢失后半截（不可逆）
    if (tab.hasMore) {
      editError.value = '当前文件大于 2MB，编辑器只载入了前半部分；保存会截断原文件，已禁止。请下载后用本地编辑器修改。'
      return
    }
    editError.value = ''
    try {
      // ⚠ 必须是 PUT（契约 `/files/write` 只注册了 PUT，见文件头注释第 1 条）。
      await api.put(API.files.write(), {
        path: joinPath(tab.dir, tab.name),
        content: tab.content,
        expect_mtime: tab.mtime,   // 乐观锁
      })
      // 成功反馈走 toast：在「保存会改磁盘上的真实文件」这个场景下，
      // 只让编辑器消失会让用户分不清「存上了」和「出错了但没报」。
      toast(`已保存 ${tab.name}`)
      editError.value = ''
      // 保存期间用户可能已切换/关闭标签：按保存开始时的 id 移除，不误删新激活的标签
      const i = tabs.value.findIndex((t) => t.id === tab.id)
      if (i >= 0) {
        tabs.value.splice(i, 1)
        if (activeId.value === tab.id) {
          const next = tabs.value[Math.min(i, tabs.value.length - 1)]
          activeId.value = next ? next.id : null
        }
      }
      if (!tabs.value.length) { minimized.value = false; maximized.value = false }
      reload()
    } catch (e) { editError.value = errorText(e) }
  }

  return {
    tabs, activeId, editing, editError, minimized, maximized,
    cancelOpen, open, closeTab, activate, minimize, restore, toggleMaximize, save,
  }
}
