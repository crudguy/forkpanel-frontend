/**
 * 站点日志的「查看 / 清空」。
 *
 * 从 SiteFormDialog 抽出来的原因不是行数，而是**错误必须落在弹窗里**：
 * 清空日志发生在编辑弹窗内，失败若写页面级 error，那行提示在遮罩之后，用户只会
 * 看到「点了确认没反应」。这层归宿判断（formError + errSeq）与确认态一起收在这里，
 * 视图只负责按钮接线，避免以后有人把它改成 toast/console 而没人发现。
 */
import { ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { toast } from '@/composables/useToast'
import type { Site } from '@/api/types'

export interface SiteLogDeps {
  /** 当前编辑的站点；null = 新建（此时没有日志可查/可清） */
  editing: Ref<Site | null>
  busy: Ref<boolean>
  formError: Ref<string>
  /** 错误序号：重建错误条以重播抖动动画 */
  errSeq: Ref<number>
}

export function useSiteLogs({ editing, busy, formError, errSeq }: SiteLogDeps) {
  /** 正在等待二次确认的日志类型；null = 无确认条 */
  const clearAsk = ref<'access' | 'error' | null>(null)
  /** 正在查看的日志类型；null = 日志弹窗关闭。由 SiteLogDialog 就地展示内容。 */
  const viewKind = ref<'access' | 'error' | null>(null)

  /** 查看日志：开弹窗（不再新标签打开下载端点）。 */
  function viewLog(kind: 'access' | 'error') {
    if (!editing.value) return
    viewKind.value = kind
  }

  function closeView() { viewKind.value = null }

  /** 清空日志（截断而非删除）：先弹内联二次确认（避免误清空），确认后 POST。 */
  async function clearLog(kind: 'access' | 'error') {
    if (!editing.value) return
    clearAsk.value = kind
  }

  function cancelClear() { clearAsk.value = null }

  async function confirmClear() {
    const kind = clearAsk.value
    clearAsk.value = null
    if (!kind || !editing.value) return
    // ⚠️ 清空日志发生在**编辑弹窗内**，错误绝不能写页面级 error——那行提示在 .mask 之后，
    //    用户只会看到"点了确认没反应"。走 formError（弹窗顶部吸顶条）。
    busy.value = true; formError.value = ''
    try {
      await api.post(API.sites.logClear(editing.value.id), { kind })
      toast(kind === 'access' ? '访问日志已清空' : '错误日志已清空')
    } catch (e) { formError.value = errorText(e); errSeq.value++ }
    finally { busy.value = false }
  }

  return { clearAsk, viewKind, viewLog, closeView, clearLog, cancelClear, confirmClear }
}
