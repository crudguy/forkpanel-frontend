/**
 * 计划任务的「执行历史」弹窗（从 CronView.vue 抽离）。
 *
 * 只列面板手动触发的记录——系统 crontab 自动执行不经过面板，无法记录。
 * 弹窗叠在列表上：错误必须落在弹窗自己的 `historyErr` 里，写页面级 error 会被
 * 遮罩挡住（用户只看到「什么都没发生」）。
 *
 * 泛型约束只要求 `{ id: string }`：`Job` interface 被三头对齐守卫钉在视图里，
 * 这里刻意不反向依赖视图类型（SFC 里的 interface 也无法被 composable import）。
 */
import { ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import type { CronRun } from '@/api/types'
import { useModal } from '@/composables/useModal'

export function useCronHistory<J extends { id: string }>() {
  const historyJob = ref<J | null>(null)
  const historyRuns = ref<CronRun[]>([])
  const historyErr = ref('')
  const historyBusy = ref(false)
  const historyBox = ref<HTMLElement | null>(null)

  async function openHistory(j: J) {
    historyJob.value = j
    historyRuns.value = []
    historyErr.value = ''
    historyBusy.value = true
    try {
      historyRuns.value = await api.get<CronRun[]>(API.cron.runs(j.id))
    } catch (e) {
      // 弹窗叠在列表上：错误必须落在弹窗内，页面级 error 会被遮罩挡住
      historyErr.value = errorText(e)
    } finally { historyBusy.value = false }
  }

  function refreshHistory() { if (historyJob.value) void openHistory(historyJob.value) }
  function closeHistory() {
    historyJob.value = null
    historyRuns.value = []
    historyErr.value = ''
  }
  const { close: closeHistoryModal } = useModal(() => !!historyJob.value, historyBox, closeHistory)

  return {
    historyJob, historyRuns, historyErr, historyBusy, historyBox,
    openHistory, refreshHistory, closeHistory, closeHistoryModal,
  }
}
