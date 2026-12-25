/**
 * EventSource（SSE）生命周期统一实现。
 *
 * 此前六处各写一份：LogsView / DashboardView / ContainersView / ExposeWizardView、
 * useServiceLogs / usePackageTaskStream。重复的代价不是"看着像"，而是：
 *   · `MAX_ES_RETRIES` 在三个文件里各定义一次——改一处、另两处不动就是静默不一致；
 *   · ContainersView / ExposeWizardView 的 `onerror` 是空实现，断网后面板长期停在
 *     「执行中」而没有任何提示（审计 P7），只有轮询兜底在后台默默跑。
 *
 * 统一后的语义：
 *   · 重连交给 EventSource 自带（浏览器按退避自动重连），这里只数**连续**失败；
 *     任何一次 onopen 都清零，瞬时抖动不会被误判成"连续失败"；
 *   · 连续失败超过 MAX_ES_RETRIES 就关流并回调 onGiveUp，由调用方回退
 *     （静态日志 / 轮询兜底 / 明确提示），绝不静默停流；
 *   · 卸载即关流：切页/切签后旧实例不释放会留一条后端订阅，属无界泄漏。
 */
import { getCurrentInstance, onUnmounted } from 'vue'

/** 连续重连失败上限：超过就停流并提示（审计 P7），避免断网时 UI 长期停在旧状态。 */
export const MAX_ES_RETRIES = 5

export interface EventStreamOptions {
  /** 流地址：**每次 open 时求值**，筛选/来源变化后重开才拿到新条件；返回空表示暂无可连的流。 */
  url: () => string | null | undefined
  /** 命名事件 → 处理函数（坏帧怎么处理由调用方决定，这里只负责派发）。 */
  events?: Record<string, (ev: MessageEvent) => void>
  /** 连上 / 重连成功：清掉断线提示等一次性状态，与「连续失败」计数同刻归零。 */
  onOpen?: () => void
  /** 每次断线（EventSource 即将自动重连），retries 为当前连续失败次数。 */
  onError?: (retries: number) => void
  /** 连续失败超限：流已关闭，调用方回退到轮询/静态数据并给出提示。 */
  onGiveUp?: (retries: number) => void
  /** 已连上时复用而非重开（全局广播流如 /events/tasks）；默认关旧开新。 */
  reuse?: boolean
}

export function useEventStream(opts: EventStreamOptions) {
  let es: EventSource | null = null
  let retries = 0

  function close() {
    if (es) { es.close(); es = null }
  }

  /** 建流并挂事件；返回是否真的连上了（url 为空时为 false）。 */
  function open(): boolean {
    if (es) {
      // 复用分支：同一路广播流已连上就不重开（重开会让服务端多一条订阅）
      if (opts.reuse) { retries = 0; return true }
      close()
    }
    retries = 0
    const url = opts.url()
    if (!url) return false
    // 环境没有 EventSource（jsdom 单测 / 极老的浏览器）时不建流：
    // 调用方仍按「没连上」处理，轮询兜底照常工作，而不是抛 ReferenceError 炸掉页面。
    if (typeof EventSource === 'undefined') return false
    es = new EventSource(url)
    es.onopen = () => {
      retries = 0
      opts.onOpen?.()
    }
    for (const [name, fn] of Object.entries(opts.events ?? {})) {
      es.addEventListener(name, fn as EventListener)
    }
    es.onerror = () => {
      retries += 1
      opts.onError?.(retries)
      if (retries > MAX_ES_RETRIES) {
        close()
        opts.onGiveUp?.(MAX_ES_RETRIES)
      }
    }
    return true
  }

  // 只在组件实例内注册卸载清理：纯 composable 单测没有实例，
  // 无条件调用 onUnmounted 会退化成一条与测试无关的 Vue 警告。
  if (getCurrentInstance()) onUnmounted(close)

  return { open, close }
}
