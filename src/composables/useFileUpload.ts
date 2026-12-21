/**
 * 文件上传：小文件直传 + 大文件分片（会话内续传）+ 失败汇总。
 *
 * 从 FilesView 抽出：上传含分片、续传、失败聚合与「传上去了但被筛选隐藏」提示，
 * 是文件页最容易分叉的一段逻辑（文件选择框与拖拽两个入口共用同一份实现）。
 * 抽成 composable 后可单测，视图只负责拿到 `File[]` 与渲染进度文案。
 */
import { ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { matchesQuery } from '@/composables/fileFilter'
import { joinPath } from '@/composables/filePath'
import { toast } from '@/composables/useToast'

/** 超过这个大小就走分片通道。小文件走单请求更省往返（分片至少要 3 次 HTTP）。 */
export const MULTIPART_THRESHOLD = 8 * 1024 * 1024

export function useFileUpload(opts: {
  /** 写权限（RBAC 权限点 + 能力位）；上传入口与拖拽都会先判它 */
  canWrite: () => boolean
  /** 页面级错误条：上传失败要落在用户看得见的地方 */
  error: Ref<string>
  /** 当前目录（上传目标 = 它 + 文件名） */
  currentPath: () => string
  /** 当前标签的筛选词：用于提示「已上传但被筛掉」 */
  filter: () => string
  /** 上传结束后刷新列表 */
  reload: () => Promise<void>
  /** 当前目录已有条目名：用于上传前同名检测（缺省不检测） */
  existingNames?: () => ReadonlySet<string>
  /** 同名覆盖确认（缺省走 window.confirm）；返回 false = 取消本次上传 */
  confirmOverwrite?: (names: string[]) => Promise<boolean> | boolean
}) {
  const uploading = ref(false)
  /** 分片上传进度文案（如 "big.iso（3/12 片）"）；空串表示当前没有进行中的上传 */
  const uploadLabel = ref('')

  function full(p: string): string {
    return joinPath(opts.currentPath(), p)
  }

  /**
   * 分片上传：init → 查已传分片 → 逐片 PUT → complete。
   *
   * 先查 status 再传，是为了**断点续传**：同一会话重试时（例如网络抖了一下、用户重选
   * 同一个文件）能跳过已成功的分片。注意每次 init 都会新建会话，所以当前实现是
   * "会话内续传"——它覆盖了"单片传输失败后重试"这类最常见的中断。真正跨会话的续传
   * 需要按文件指纹索引历史会话，那是另一个量级的设计，不做半成品。
   */
  async function uploadMultipart(f: File, onProgress: (done: number, total: number) => void) {
    const init = await api.post<{ upload_id: string; chunk_size: number; total_chunks: number }>(
      API.files.multipartInit(), { path: full(f.name), size: f.size })
    const { upload_id, chunk_size, total_chunks } = init
    const st = await api.get<{ received: number[] }>(API.files.multipartItem(upload_id))
    const have = new Set(st.received)
    for (let i = 0; i < total_chunks; i++) {
      if (!have.has(i)) {
        const start = i * chunk_size
        const blob = f.slice(start, Math.min(start + chunk_size, f.size))
        await api.putRaw(API.files.multipartChunk(upload_id, i), blob)
      }
      onProgress(i + 1, total_chunks)
    }
    return api.post<{ path: string; size: number }>(API.files.multipartComplete(upload_id))
  }

  /**
   * 上传一批文件（**两个入口共用**：文件选择框 + 拖拽）。
   *
   * 刻意从 `onUploadFiles(ev)` 里剥出来：原实现直接从 `ev.target.files` 取文件，
   * 于是拖拽路径根本无法复用它——只能再写一份，而上传含分片/续传/失败汇总三段
   * 逻辑，副本一旦分叉（比如只在一边加了分片阈值判断）就会静默不一致。
   * 现在事件处理只负责「从哪拿到 File[]」，其余全部走这里。
   */
  async function uploadFiles(files: File[]) {
    if (!files.length || !opts.canWrite()) return
    // 同名覆盖确认：后端 upload 会直接覆盖已存在文件（无回收站、不可恢复），
    // 上传前先按当前目录条目检测，命中时让用户确认；取消则本次一个都不传。
    const existing = opts.existingNames?.() ?? new Set<string>()
    const clashes = files.filter(f => existing.has(f.name)).map(f => f.name)
    if (clashes.length) {
      const ask = opts.confirmOverwrite ?? ((names: string[]) =>
        typeof window !== 'undefined' && typeof window.confirm === 'function'
          && window.confirm(`当前目录已存在同名项：${names.join('、')}。继续上传会覆盖原内容（不可恢复），是否继续？`))
      let ok = false
      try { ok = await Promise.resolve(ask(clashes)) } catch { ok = false }
      if (!ok) {
        toast('已取消同名覆盖，未上传任何文件')
        return
      }
    }
    uploading.value = true; opts.error.value = ''
    const failed: string[] = []
    const usedMultipart = files.some(f => f.size > MULTIPART_THRESHOLD)
    try {
      for (const f of files) {
        try {
          if (f.size > MULTIPART_THRESHOLD) {
            uploadLabel.value = `${f.name}（准备中…）`
            await uploadMultipart(f, (done, total) => {
              uploadLabel.value = `${f.name}（${done}/${total} 片）`
            })
          } else {
            await api.putRaw<{ path: string; size: number }>(
              API.files.upload(), f, { params: { path: full(f.name) } })
          }
        } catch (err) { failed.push(`${f.name}: ${errorText(err)}`) }
        finally { uploadLabel.value = '' }
      }
      if (failed.length) opts.error.value = `部分上传失败 — ${failed.join('；')}`
      else if (usedMultipart) toast(`已上传 ${files.length} 个文件（大文件走了分片通道）`)
      else toast(`已上传 ${files.length} 个文件`)
      await opts.reload()
      // 上传成功后如果有筛选词且新文件不匹配，列表里会「看不见刚传上去的文件」——
      // 用户第一反应是上传失败。这里补一句明确提示并给出清除筛选的出口。
      // 不自动清空查询：用户正在按条件找东西时，替他清掉搜索框更粗暴。
      if (!failed.length && opts.filter()) {
        // 复用 fileFilter 的 matchesQuery（与列表筛选同一规则），不在这里重写 includes。
        const names = files.map(f => f.name).filter(n => !matchesQuery(n, opts.filter()))
        if (names.length) {
          toast(names.length === 1
            ? `已上传，但 ${names[0]} 不匹配当前筛选「${opts.filter().trim()}」，列表中不可见`
            : `已上传，但 ${names.length} 个文件不匹配当前筛选「${opts.filter().trim()}」，列表中不可见`)
        }
      }
    } finally { uploading.value = false; uploadLabel.value = '' }
  }

  return { uploading, uploadLabel, uploadFiles }
}
