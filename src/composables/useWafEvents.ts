/**
 * WAF「日志与告警」页签的拦截事件状态（从 WafView 抽离）。
 *
 * 这里有三处页面上看不出来、错了却会静默误导的行为：
 *   1. 事件接口**不返回总数**——末页只能靠「本页是否取满」判断，编一个假总数会让
 *      分页器永远显示「下一页」；
 *   2. 改筛选必须回第 1 页——否则换个站点仍停在第 3 页，看到空屏以为没事件；
 *   3. 规则标记未知时原样透出（空串才是「未归因」），吞成固定文案会让新增规则
 *      在界面上彻底消失。
 */
import { computed, ref, watch, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import type { BlockEvent, Site } from '@/api/types'
import { PAGE_SIZE_ALL } from '@/composables/useTableControls'
import { fetchAllPages } from '@/composables/fetchAllPages'

export const EVT_DEFAULT_SIZE = 100
/** 后端单页上限 500（routes/waf_events.rs limit.clamp(1, 500)）：逐页取「全部」时的请求条数 */
const EVT_ALL_CHUNK = 500

/** 状态码 → 中文动作。未知码原样返回数字（与后端只给 403/405/429 的现状一致）。 */
export function evtStatusLabel(st: number): string {
  if (st === 403) return '拦截'
  if (st === 405) return '方法拒绝'
  if (st === 429) return '限速'
  return String(st)
}

/** 归因标记 → 中文规则名。与后端 `rule_label()` 同口径。 */
export const RULE_LABELS: Record<string, string> = {
  waf_ua: '恶意 UA',
  waf_sqli: 'SQL 注入',
  waf_xss: 'XSS',
  waf_trav: '路径穿越',
  waf_noua: '空 UA',
  waf_method: '非常见方法',
  waf_hidden: '隐藏文件',
  waf_repo: '版本库目录',
  waf_backup: '备份文件',
  waf_path: '敏感路径',
  ip_allow: 'IP 白名单外',
  ip_deny: 'IP 黑名单',
}

/** 未知标记原样透出（不吞成「未归因」）；空串才是真未归因。 */
export function evtRuleLabel(rule: string): string {
  if (!rule) return '未归因'
  return RULE_LABELS[rule] ?? rule
}

/**
 * @param sites 站点列表（用于统计「哪些站点没开独立日志」的提示文案）。
 */
export function useWafEvents(sites: Ref<Site[]>) {
  const events = ref<BlockEvent[]>([])
  const filters = ref<{ site: string; status: string }>({ site: '', status: '' })
  const loading = ref(false)
  const error = ref('')
  const hasMore = ref(false)
  const size = ref(EVT_DEFAULT_SIZE)
  const page = ref(1)
  /** 选「全部」但事件数超过逐页拉取硬顶时置真（页面据此显示可见提示） */
  const allTruncated = ref(false)

  /** 未开独立 access log 的站点数——采集不到，如实提示 */
  const sitesWithoutLog = computed(() => sites.value.filter(s => !s.log_access).length)

  /**
   * 「威胁日志」区块说明的纯文本版：与气泡 slot 里的文案逐字一致。
   * 宽气泡同时给 text：HintTip 的渲染门控目前只看 text prop，只传 slot 气泡不会渲染。
   */
  const threatLogTip = computed(() => `仅采集开了独立 access log 的站点${sitesWithoutLog.value
    ? `（当前 ${sitesWithoutLog.value} 个站点未开，不会出现在此）` : ''}。要开启某站日志，到「网站 → 编辑站点」打开独立日志。`)

  /** 加载拦截事件。筛选：站点 / 状态码。 */
  async function loadEvents() {
    loading.value = true; error.value = ''
    try {
      const base = new URLSearchParams()
      if (filters.value.site) base.set('site', filters.value.site)
      if (filters.value.status) base.set('status', filters.value.status)
      if (size.value === PAGE_SIZE_ALL) {
        // 接口无总数且 limit 封顶 500：按批拉取直到取不满或触到硬顶
        const res = await fetchAllPages<BlockEvent>({
          chunk: EVT_ALL_CHUNK,
          fetchPage: async (n) => {
            const q = new URLSearchParams(base)
            q.set('limit', String(EVT_ALL_CHUNK))
            q.set('offset', String((n - 1) * EVT_ALL_CHUNK))
            const items = await api.get<BlockEvent[]>(`${API.waf.events.list()}?${q.toString()}`)
            return { items: items ?? [] }
          },
        })
        events.value = res.rows
        allTruncated.value = res.truncated
        hasMore.value = false
      } else {
        const p = new URLSearchParams(base)
        p.set('limit', String(size.value))
        p.set('offset', String((page.value - 1) * size.value))
        const list = await api.get<BlockEvent[]>(`${API.waf.events.list()}?${p.toString()}`)
        events.value = list
        // 「本页取满」= 可能还有下一页；取不满就是末页（无总数时唯一可靠的判据）
        hasMore.value = list.length >= size.value
        allTruncated.value = false
      }
    } catch (e) {
      error.value = errorText(e)
    } finally { loading.value = false }
  }

  function changeSize(n: number) { size.value = n; page.value = 1; void loadEvents() }
  function gotoPage(p: number) {
    if (size.value === PAGE_SIZE_ALL) return
    page.value = Math.max(1, p); void loadEvents()
  }

  /** 改筛选条件必须回第 1 页：否则「换了个站点，停在第 3 页」看到的是空屏或错位数据 */
  watch(filters, () => { page.value = 1 }, { deep: true })

  return {
    events, filters, loading, error, hasMore, allTruncated, size, page,
    sitesWithoutLog, threatLogTip,
    loadEvents, changeSize, gotoPage, evtStatusLabel, evtRuleLabel,
  }
}
