import { computed, ref, type Ref } from 'vue'
import type { Site } from '@/api/types'
import { validateIdleTimeout, type Draft } from '@/composables/siteWaf'

/**
 * WAF 页「空闲连接超时」弹窗状态与草稿写回（第一波⑤，049）。
 *
 * 表格列宽已按控件实宽定死，故不加列；空闲超时经「连接数」格下的小按钮打开弹窗，
 * 保存回草稿、随「应用」一起下发（conn_idle_timeout 恒下发，0 也发，确保可清空）。
 */
export function useWafIdleTimeout(sites: Ref<Site[]>, drafts: Ref<Record<number, Draft>>) {
  const idleSiteId = ref<number | null>(null)
  const idleSec = ref<number>(0)
  const idleError = ref('')
  const idleName = computed(() => sites.value.find(s => s.id === idleSiteId.value)?.name ?? '')
  const idleOpen = computed(() => idleSiteId.value !== null)
  function openIdle(s: Site) {
    idleSiteId.value = s.id
    idleSec.value = drafts.value[s.id]?.connIdle ?? 0
    idleError.value = ''
  }
  function closeIdle() { idleSiteId.value = null }
  function saveIdle() {
    const err = validateIdleTimeout(idleSec.value)
    if (err) { idleError.value = err; return }
    const d = idleSiteId.value != null ? drafts.value[idleSiteId.value] : undefined
    if (d) d.connIdle = idleSec.value
    closeIdle()
  }
  return { idleSec, idleError, idleName, idleOpen, openIdle, closeIdle, saveIdle }
}
