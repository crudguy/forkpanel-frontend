/**
 * 「草稿未应用 → 离开守卫」（P2-4，WafView 首用）。
 *
 * 语义：
 * - `dirtyCount` 从 0 变非 0（用户刚改了草稿）时置位 `leaveBlock`；
 * - 置位后 `beforeunload` 弹浏览器原生确认（只拦「带未应用改动切走」那一次）；
 * - 重新拉取数据后调 `reset()` 复位（草稿回到生效值）。
 *
 * 为什么不用 `beforeRouteLeave`：它会打断 `v-show` 保状态（未应用草稿会丢）。
 * `beforeunload` 只能弹原生框，文案由浏览器决定，故本模块不拼文案。
 */
import { onMounted, onUnmounted, ref, watch, type ComputedRef, type Ref } from 'vue'

export function useDraftLeaveGuard(dirtyCount: Ref<number> | ComputedRef<number>) {
  const leaveBlock = ref(false)

  watch(dirtyCount, (n, prev) => {
    if (n > 0 && (prev ?? 0) === 0) leaveBlock.value = true
  })

  function onBeforeUnload(e: BeforeUnloadEvent) {
    if (!leaveBlock.value || dirtyCount.value === 0) return
    e.preventDefault()
    e.returnValue = ''
  }
  onMounted(() => { window.addEventListener('beforeunload', onBeforeUnload) })
  onUnmounted(() => { window.removeEventListener('beforeunload', onBeforeUnload) })

  /** 草稿回到生效值（load 完成）后复位守卫。 */
  function reset() { leaveBlock.value = false }

  return { leaveBlock, reset }
}
