/**
 * 服务详情的「日志」页签：一次性 journal + SSE 实时跟随（从 ServiceDetailView 抽离）。
 *
 * 三条静默故障边界（本模块最值钱的部分）：
 *  1. 换服务时日志请求后到会覆盖新服务的日志（显示 A 的日志却标着 B）→ jSeq 守卫；
 *  2. SSE 断线必须给反馈且有重连上限，否则用户以为"实时"其实早断了；
 *  3. journalctl 从旧到新输出，不滚底则第一屏看到最旧日志，误以为"排序乱了"。
 */
import { ref, nextTick, type Ref } from 'vue'
import { api, errorText, isUnsupported } from '@/api/client'
import { API } from '@/api/endpoints'
import type { ServiceJournal } from '@/api/types'

/** SSE 跟随保留的行数上限：渭流不断累积会吃内存，超出丢最旧。 */
export const MAX_KEEP = 500
/** 连续重连失败上限：超过就退回静态日志并明确告知（审计 P7） */
export const MAX_ES_RETRIES = 5
/** 自动滚底节流窗口（ms）：100ms 内多次新行只滚一次，避免每条 SSE 都强制重排 */
export const SCROLL_THROTTLE_MS = 100

/** 断线文案：上限与重连次数都写明，不让用户以为还在实时跟随。 */
export function followFailMessage(retries: number): string {
  return `实时跟随已断开（连续 ${retries} 次重连失败），已退回静态日志`
}

export interface ServiceLogsDeps {
  /** 当前服务名（null = 未加载/已切走） */
  serviceName: Ref<string | null>
  /** 用于 SSE 流地址的 unit（路由参数） */
  unit: Ref<string>
}

export function useServiceLogs(deps: ServiceLogsDeps) {
  const journal = ref<string[]>([])
  const jLoading = ref(false)
  const jError = ref('')
  const jTimedOut = ref(false)
  const logEl = ref<HTMLElement | null>(null)
  const follow = ref(false)

  let jSeq = 0
  let logScrollTimer: number | undefined
  let es: EventSource | null = null
  let esRetries = 0

  function scrollLogBottom() {
    if (logScrollTimer) return
    logScrollTimer = window.setTimeout(() => {
      logScrollTimer = undefined
      // 滚底用 nextTick 等 DOM 更新完，否则 scrollHeight 还是旧值
      void nextTick(() => { if (logEl.value) logEl.value.scrollTop = logEl.value.scrollHeight })
    }, SCROLL_THROTTLE_MS)
  }

async function loadJournal(opts: { keepError?: boolean } = {}) {
  const name = deps.serviceName.value
  if (!name) return
  const seq = ++jSeq
  jLoading.value = true
  // 跟随断线退回静态日志时，断线原因必须留在页面上；
  // 其余调用（首次加载/手动刷新）照旧从干净状态开始。
  if (!opts.keepError) jError.value = ''
    try {
      const r = await api.get<ServiceJournal>(API.services.journal(name), { params: { lines: 200 } })
      if (seq !== jSeq) return
      journal.value = r.lines ?? []
      jTimedOut.value = !!r.timed_out
      scrollLogBottom()
    } catch (e) {
      if (seq !== jSeq) return
      jTimedOut.value = false
      jError.value = isUnsupported(e) ? '日志查看功能即将推出' : errorText(e)
    } finally { if (seq === jSeq) jLoading.value = false }
  }

  function closeFollow() { if (es) { es.close(); es = null } }

  function openFollow() {
    closeFollow()
    esRetries = 0
    journal.value = []
    // 跟随是流式的，没有「一次性读取被砍断」这回事，进去就得清掉上次的标记；
    // 上一次跟随失败留下的断线提示也一并清掉，重新点跟随＝重新开始。
    jTimedOut.value = false
    jError.value = ''
    es = new EventSource(API.services.journalStream(deps.unit.value, 200))
    es.onopen = () => { esRetries = 0 }
    es.addEventListener('log', (ev: MessageEvent) => {
      try {
        const d = JSON.parse(ev.data) as { line: string }
        journal.value.push(d.line)
        if (journal.value.length > MAX_KEEP) journal.value.splice(0, journal.value.length - MAX_KEEP)
        scrollLogBottom()
      } catch { /* 忽略坏帧 */ }
    })
    es.onerror = () => {
      esRetries += 1
      if (esRetries > MAX_ES_RETRIES) {
        closeFollow()
        follow.value = false
        jError.value = followFailMessage(MAX_ES_RETRIES)
        // keepError：静态日志重载不能把刚写下的断线原因洗掉
        void loadJournal({ keepError: true })
      }
    }
  }

  function toggleFollow() {
    follow.value = !follow.value
    if (follow.value) openFollow()
    else { closeFollow(); void loadJournal() }
  }

  function teardown() {
    closeFollow()
    if (logScrollTimer) clearTimeout(logScrollTimer)
  }

  return {
    journal, jLoading, jError, jTimedOut, logEl, follow,
    loadJournal, toggleFollow, closeFollow, teardown, scrollLogBottom,
  }
}
