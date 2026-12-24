/**
 * 文件页的通用输入弹窗 + 建目录 / 重命名 / 改权限（从 FilesView.vue 抽离）。
 *
 * 审计 F3/U5：替代 window.prompt——原生弹窗脱离设计系统且无校验。
 * 这里钉住两条易静默出错的语义：
 * 1. 校验错误必须留在弹窗自己的 `askErr` 里：写页面级 error 会被遮罩挡住，
 *    用户只看到点「确定」没反应。
 * 2. `ask` 同时是批量操作（移动/复制到目标目录）的输入载体——useFileBatch
 *    直接持有同一个 ref，所以这里不能另造一份弹窗状态。
 *
 * `error` / `reload` / `full` 由视图注入（能力门控与规范路径守卫钉在视图里），
 * 不反向依赖视图。
 */
import { ref, watch, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { isOctalMode } from '@/composables/filePath'
import { useModal } from '@/composables/useModal'
import { toast } from '@/composables/useToast'
import type { FileAsk } from '@/composables/useFileBatch'
import type { FileEntry } from '@/composables/useFileTabs'

export interface FileAskDeps {
  error: Ref<string>
  reload: () => void
  /** 条目名 → 规范完整路径（视图的 full，读当前标签路径） */
  full: (name: string) => string
}

export function useFileAsk({ error, reload, full }: FileAskDeps) {
  const ask = ref<FileAsk | null>(null)
  const askErr = ref('')
  // 换一次弹窗内容就清掉上一次的校验错误，否则旧错误会挂在新弹窗上
  watch(ask, () => { askErr.value = '' })

  function askOk() {
    const a = ask.value; if (!a) return
    askErr.value = ''
    if (a.validate) {
      const err = a.validate(a.value)
      if (err) { askErr.value = err; return }   // 不关弹窗：让用户当场改正
    }
    const cb = a.onOk
    ask.value = null
    cb(a.value.trim())
  }

  // Esc 关闭 + Tab 焦点陷阱 + 打开聚焦 + 关闭后焦点返还。
  // X / 点遮罩 / 取消按钮统一走 closeAsk（与全站其它弹窗同一套离场行为）。
  const askBox = ref<HTMLElement | null>(null)
  const { close: closeAsk } = useModal(() => !!ask.value, askBox, () => { ask.value = null })

  function askMkdir() {
    ask.value = {
      title: '新建文件夹', label: '文件夹名称', value: '', placeholder: 'new-folder',
      okText: '创建',
      onOk: (v) => {
        api.post(API.files.mkdir(), { path: full(v) })
          .then(() => { toast(`已创建 ${v}`); reload() })
          .catch((e) => { error.value = errorText(e) })
      },
    }
  }

  function askRename(e: FileEntry) {
    ask.value = {
      title: '重命名', label: '新名称', value: e.name, okText: '重命名',
      validate: (v) => (!v.trim() ? '名称不能为空' : null),
      onOk: (v) => {
        api.post(API.files.rename(), { from: full(e.name), to: full(v) })
          .then(() => { toast(`已重命名为 ${v}`); reload() })
          .catch((err) => { error.value = errorText(err) })
      },
    }
  }

  function askChmod(e: FileEntry) {
    ask.value = {
      kind: 'chmod',
      title: '修改权限', label: '八进制权限（也可直接勾选上方选项）',
      value: e.mode ?? '', placeholder: '644', okText: '应用',
      validate: (v) => (isOctalMode(v) ? null : '必须是 3-4 位八进制数，如 644'),
      onOk: (v) => {
        api.post(API.files.chmod(), { path: full(e.name), mode: v })
          .then(() => { toast(`已修改 ${e.name} 权限为 ${v}`); reload() })
          .catch((err) => { error.value = errorText(err) })
      },
    }
  }

  return { ask, askErr, askBox, askOk, closeAsk, askMkdir, askRename, askChmod }
}
