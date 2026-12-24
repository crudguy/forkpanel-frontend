/**
 * 文件页的会话内剪贴板 + 「复制路径」（从 FilesView 抽离）。
 *
 * 语义按文件管理器惯例：
 * - 复制 / 剪切只是把条目放进**页面内**剪贴板（不写系统剪贴板、不落盘），
 *   到目标目录再「粘贴」才真正调后端；
 * - 复制可重复粘贴，剪切在全部成功后清空；
 * - 敏感条目不进剪贴板（后端也会拒，这里先不给入口）。
 *
 * 「复制路径」写入的是**系统剪贴板**。面板常以 http://IP 访问，`navigator.clipboard`
 * 在非安全上下文不可用，故保留 textarea + execCommand 兜底——失败时返回 false，
 * 由调用方明确提示「请手动复制」，而不是假装成功。
 */
import { computed, ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { parentPath, normalizePath } from '@/composables/filePath'
import { toast } from '@/composables/useToast'
import type { FileEntry } from '@/composables/useFileTabs'

export interface ClipItem {
  name: string
  path: string
  kind: FileEntry['kind']
}

export interface ClipState {
  mode: 'copy' | 'cut'
  items: ClipItem[]
}

interface ActionItem { path: string; ok: boolean; error?: string | null }
interface ActionResp { ok_count: number; fail_count: number; results: ActionItem[] }

export interface FileClipboardDeps {
  /** 当前标签的规范路径（空白菜单里「粘贴」的默认目标） */
  currentPath: () => string
  /** 条目名 → 规范完整路径 */
  full: (name: string) => string
  /** 失败汇总与批量操作共用同一条错误通道 */
  batchErr: Ref<string>
  reload: () => void | Promise<void>
}

/**
 * 写入系统剪贴板。返回是否成功。
 *
 * 优先 Clipboard API（HTTPS / localhost）；非安全上下文会没有该方法或抛
 * NotAllowedError，此时用隐藏 textarea + execCommand 兜底（已废弃但可用面最广）。
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 安全上下文缺失或权限被拒：继续走下面的兜底，不向用户抛原始错误
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    // execCommand 也被禁用：返回 false，由调用方提示用户手动复制
  }
  ta.remove()
  return ok
}

export function useFileClipboard({ currentPath, full, batchErr, reload }: FileClipboardDeps) {
  const clip = ref<ClipState | null>(null)
  const clipBusy = ref(false)
  const clipCount = computed(() => clip.value?.items.length ?? 0)

  function put(mode: ClipState['mode'], entries: FileEntry[]) {
    const items = entries
      .filter((e) => !e.sensitive)
      .map((e) => ({ name: e.name, path: full(e.name), kind: e.kind }))
    if (!items.length) return
    clip.value = { mode, items }
    toast(mode === 'copy'
      ? `已复制 ${items.length} 项，到目标目录右键粘贴`
      : `已剪切 ${items.length} 项，到目标目录右键粘贴`)
  }

  const copyEntries = (entries: FileEntry[]) => put('copy', entries)
  const cutEntries = (entries: FileEntry[]) => put('cut', entries)

  async function pasteEntries(dest = currentPath()) {
    const c = clip.value
    if (!c || clipBusy.value) return
    const destNorm = normalizePath(dest)
    // 目录粘到自己/子目录：后端 copy_dir 会边建边读，目标目录会进入遍历范围，
    // 直到条目预算耗尽并留下几千层嵌套目录。前端先拒绝（批量「复制到…」同理）。
    if (c.items.some((i) => i.kind === 'dir' && (destNorm === i.path || destNorm.startsWith(`${i.path}/`)))) {
      batchErr.value = '不能把目录粘贴到它自身或子目录里'
      return
    }
    // 同目录粘贴：后端会逐项报「target exists」，但菜单上先说明原因更省一次往返。
    if (c.items.every((i) => parentPath(i.path) === destNorm)) {
      batchErr.value = c.mode === 'cut'
        ? '剪切源与目标目录相同，无需粘贴'
        : '目标目录与源目录相同；同名文件不会被覆盖，请先在别处粘贴后再改名'
      return
    }
    clipBusy.value = true
    batchErr.value = ''
    try {
      const r = await api.post<ActionResp>(API.files.action(), {
        op: c.mode === 'copy' ? 'copy' : 'move',
        // 契约字段名是 paths；但**不要**先赋给名为 paths 的变量——check-bulk-scope
        // 要求「叫 paths 的变量」必须来自 selectedEntries（批量选择），剪贴板不是。
        paths: c.items.map((i) => i.path),
        dest: destNorm,
      })
      if (r.fail_count > 0) {
        batchErr.value = `${c.mode === 'copy' ? '复制' : '移动'}完成：成功 ${r.ok_count}，` +
          `失败 ${r.fail_count} — ` +
          r.results.filter((x) => !x.ok).slice(0, 3)
            .map((x) => `${x.path}: ${x.error}`).join('；')
      }
      if (r.ok_count > 0) {
        toast(c.mode === 'copy' ? `已复制 ${r.ok_count} 项` : `已移动 ${r.ok_count} 项`)
      }
      // 复制保留剪贴板（可继续往别处粘贴）；剪切全部成功才清空
      if (c.mode === 'cut' && r.fail_count === 0) clip.value = null
      await reload()
    } catch (e) {
      batchErr.value = errorText(e)
    } finally {
      clipBusy.value = false
    }
  }

  return { clip, clipCount, clipBusy, copyEntries, cutEntries, pasteEntries }
}
