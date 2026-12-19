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
import { ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { joinPath } from '@/composables/filePath'
import { toast } from '@/composables/useToast'
import type { FileEntry } from '@/composables/useFileTabs'

export interface FileEditState {
  dir: string
  name: string
  content: string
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
  const editing = ref<FileEditState | null>(null)

  // 打开序号：取消（切/关标签）与每次新开都会 +1，慢响应回来时序号已变就丢弃。
  let openSeq = 0
  function cancelOpen() { ++openSeq }

  async function open(e: FileEntry) {
    if (e.sensitive) { error.value = '该文件受保护，不可通过面板读取'; return }
    const seq = ++openSeq
    try {
      const r = await api.get<{
        content: string | null
        binary: boolean
        size: number
        has_more: boolean
      }>(API.files.read(), {
        params: { path: joinPath(currentPath(), e.name) },
      })
      if (seq !== openSeq) return
      if (r.binary) { error.value = '二进制文件不支持在线编辑'; return }
      // has_more 为真说明后端按 2MB 上限截断了：完整文件比这大，编辑框里只有前半截。
      // 允许打开查看，但 save 会拒绝写回（见下方 hasMore 判据）。
      editing.value = {
        dir: currentPath(), name: e.name, content: r.content ?? '',
        mtime: e.modified, hasMore: r.has_more,
      }
    } catch (err) { if (seq === openSeq) error.value = errorText(err) }
  }

  async function save() {
    if (!editing.value) return
    // 只读账号：编辑器已只读化、保存钮已隐藏，这里再兜一道，防止绕过按钮直接调用
    if (!canWrite()) { error.value = '当前账号无文件写入权限，保存已阻止'; return }
    // 截断预览严禁写回：否则覆盖原文件即丢失后半截（不可逆）
    if (editing.value.hasMore) {
      error.value = '当前文件大于 2MB，编辑器只载入了前半部分；保存会截断原文件，已禁止。请下载后用本地编辑器修改。'
      return
    }
    try {
      // ⚠ 必须是 PUT（契约 `/files/write` 只注册了 PUT，见文件头注释第 1 条）。
      await api.put(API.files.write(), {
        path: joinPath(editing.value.dir, editing.value.name),
        content: editing.value.content,
        expect_mtime: editing.value.mtime,   // 乐观锁
      })
      // 成功反馈走 toast：在「保存会改磁盘上的真实文件」这个场景下，
      // 只让编辑器消失会让用户分不清「存上了」和「出错了但没报」。
      toast(`已保存 ${editing.value.name}`)
      editing.value = null
      reload()
    } catch (e) { error.value = errorText(e) }
  }

  return { editing, cancelOpen, open, save }
}
