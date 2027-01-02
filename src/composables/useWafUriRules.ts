import { computed, ref, type Ref } from 'vue'
import type { Site, UriRateRule } from '@/api/types'
import { normalizeUriRules, validateUriRulesInput, type Draft } from '@/composables/siteWaf'

/**
 * WAF 页「按 URI 路径的细粒度限速」弹窗状态与草稿写回（第一波④，048）。
 *
 * 表格列宽已按控件实宽定死，故不加列；路径规则经「CC 限速」格下的小按钮打开弹窗
 * 编辑，保存回草稿、随「应用」一起下发（uri_rate_rules 恒下发）。
 */
export function useWafUriRules(sites: Ref<Site[]>, drafts: Ref<Record<number, Draft>>) {
  const urSiteId = ref<number | null>(null)
  const urRows = ref<UriRateRule[]>([])
  const urError = ref('')
  const urName = computed(() => sites.value.find(s => s.id === urSiteId.value)?.name ?? '')
  const urOpen = computed(() => urSiteId.value !== null)
  function openUriRules(s: Site) {
    urSiteId.value = s.id
    urRows.value = normalizeUriRules(drafts.value[s.id]?.uriRules).map(r => ({ ...r }))
    urError.value = ''
  }
  function closeUriRules() { urSiteId.value = null }
  function addUriRow() { urRows.value.push({ prefix: '', rate_per_sec: 10, burst: 0 }) }
  function delUriRow(i: number) { urRows.value.splice(i, 1) }
  function saveUriRules() {
    const err = validateUriRulesInput(urRows.value)
    if (err) { urError.value = err; return }
    const d = urSiteId.value != null ? drafts.value[urSiteId.value] : undefined
    if (d) d.uriRules = normalizeUriRules(urRows.value)
    closeUriRules()
  }
  return {
    urSiteId, urRows, urError, urName, urOpen,
    openUriRules, closeUriRules, addUriRow, delUriRow, saveUriRules,
  }
}
