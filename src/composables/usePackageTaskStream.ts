/**
 * 软件安装/卸载/升级任务的 SSE 进度条（从 ServicesView.vue 抽离）。
 *
 * 为什么单独一个模块：这段逻辑有四条「错了会静默走偏」的历史教训，必须可单测——
 *   · 后端成功终态是 `ok`，不是 `done`（写成 done 则刷新分支永不命中，装完软件列表不更新）；
 *   · progress/log 事件到达 = 任务真的拿到闸门开始跑了，状态必须从 queued 纠正到 running，
 *     否则会出现「排队中 5%」这种自相矛盾的组合；
 *   · 入队 → 订阅有时间差，极短任务可能在连上前就结束，连上后要补一次 HTTP 同步；
 *   · SSE 的 finished 与补同步会同时命中终态，必须按 id 去重，否则刷新两次。
 *
 * 边界：长连接生命周期、事件解析、终态判定都在这里；视图只注入「页面错误条」与
 * 「成功后刷新三个列表」的回调，避免本模块直接碰软件/服务列表状态。
 */
import { ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { TASK_FINISHED, taskStateBadge, taskStateLabel, type TaskRun } from '@/api/types'

/** 一条任务条：pkg 用于「只禁同一个包」的并行门控，out 只留尾部若干行。 */
export interface TaskWatch {
  id: number
  pkg: string
  label: string
  state: string
  percent: number
  out?: string[]
}

export interface PackageTaskStreamDeps {
  /** 页面级错误条：断线且重连失败时写这里（不清空列表，避免把用户正在看的任务弄丢）。 */
  error: Ref<string>
  /** 成功终态后刷新软件清单 / 可升级探测 / 服务列表（视图注入）。 */
  onSucceeded: () => void
}

/** 连续重连失败上限：超过就停流并提示，避免断网时 UI 长期停在「执行中」却无提示。 */
export const MAX_ES_RETRIES = 5
/** 日志只留尾部：apt 输出很长，别把内存撑爆。 */
export const MAX_OUT_LINES = 10

export function usePackageTaskStream({ error, onSucceeded }: PackageTaskStreamDeps) {
  const FINISHED = TASK_FINISHED
  const tasks = ref<TaskWatch[]>([])
  /** 已处理过终态的任务 id（SSE 与补同步会重复命中，去重）。 */
  const settled = new Set<number>()
  let es: EventSource | null = null
  let esRetries = 0

  function findTask(id: number) { return tasks.value.find(t => t.id === id) }

  /** 该逻辑包是否有进行中的任务——只禁**同一个包**的重复提交，不同包可并行。 */
  function pkgBusy(name: string) {
    return tasks.value.some(t => t.pkg === name && !FINISHED.has(t.state))
  }

  /** 徽标与文案统一走共享词表（src/api/types.ts），与任务中心口径一致。 */
  function taskBadge(s: string) { return taskStateBadge(s) }
  function taskStateText(s: string) { return taskStateLabel(s) }

  /** 单帧解析：坏帧直接丢弃，不阻断后续事件。 */
  function parseEv<T>(ev: MessageEvent): T | null {
    try { return JSON.parse(ev.data) as T } catch { return null }
  }

  function stopWatch() { if (es) { es.close(); es = null } }

  function dismissTask(id: number) {
    tasks.value = tasks.value.filter(t => t.id !== id)
    if (!tasks.value.length) stopWatch()
  }

  function watchTask(id: number, pkg: string, label: string) {
    // 幂等：后端把重复提交合并到同一 task_id，前端不能再插一条重复行
    if (!findTask(id)) {
      tasks.value = [...tasks.value, { id, pkg, label, state: 'queued', percent: 0, out: [] }]
    }
    openTaskStream()
    // 补一次状态同步，兜住「订阅前就已结束」的时间差（见 syncTaskOnce 注释）
    void syncTaskOnce(id)
  }

  function openTaskStream() {
    // 流是全局的（/events/tasks 广播所有任务），已连上就复用，绝不重开
    if (es) { esRetries = 0; return }
    esRetries = 0
    es = new EventSource(API.events.tasks())
    es.onopen = () => { esRetries = 0 }
    // 事件里带 id：按 id 落到对应任务行；不属于本页已知任务的事件直接忽略。
    // 收到 progress / log 就说明任务**真的开始跑了**（后端是拿到闸门之后才上报的），
    // 状态必须一并纠正：前端只在建行时写 'queued'，此后仅 finished 与补同步会更新，
    // 会漏掉 queued → running 这一跃迁，显示出「排队中 5%」这种自相矛盾的组合。
    es.addEventListener('progress', (ev: MessageEvent) => {
      const d = parseEv<{ id: number; percent: number }>(ev)
      if (!d) return
      const t = findTask(d.id)
      if (!t) return
      t.percent = d.percent ?? 0
      if (t.state === 'queued') t.state = 'running'
    })
    es.addEventListener('log', (ev: MessageEvent) => {
      const d = parseEv<{ id: number; line: string }>(ev)
      if (!d) return
      const t = findTask(d.id)
      if (!t) return
      if (t.state === 'queued') t.state = 'running'
      const out = t.out ?? []
      out.push(d.line)
      t.out = out.slice(-MAX_OUT_LINES)
    })
    es.addEventListener('finished', (ev: MessageEvent) => {
      const d = parseEv<{ id: number; state: string }>(ev)
      if (!d) return
      const t = findTask(d.id)
      if (!t) return
      t.state = d.state
      void onTaskFinished(d.id, d.state)
    })
    // EventSource 断线会自动重连，但要给失败反馈与重连上限（同 LogsView 审计 P7）：
    // 此前无上限，断网/后端重启时 UI 会长期停在「执行中」而没有任何提示。
    es.onerror = () => {
      esRetries += 1
      if (esRetries > MAX_ES_RETRIES) {
        stopWatch()
        // 不清空列表（清空等于把用户正在看的任务弄丢）：尽力用 HTTP 补一次真实状态
        const pending = tasks.value.filter(t => !FINISHED.has(t.state))
        for (const t of pending) void syncTaskOnce(t.id)
        const who = pending.map(t => t.label).join('、')
        error.value = `任务进度实时推送已断开（连续 ${MAX_ES_RETRIES} 次重连失败）：${who || '进行中的任务'} 可能仍在执行，可到任务中心查看`
      }
    }
  }

  /** 入队 → 订阅之间存在时间差，极短的任务可能在连上 SSE 前就已结束；
      连上后补一次状态同步，避免进度条永远停在「执行中」。
      也要把 queued 同步过来：包任务是串行排队的，后提交的那条会先停在 queued。 */
  async function syncTaskOnce(id: number) {
    if (!findTask(id)) return
    try {
      const r = await api.get<TaskRun[] | { tasks: TaskRun[] }>(API.tasks.list())
      const list = Array.isArray(r) ? r : (r.tasks ?? [])
      const row = list.find(x => x.id === id)
      if (!row) return
      const cur = findTask(id)
      if (!cur) return
      if (row.progress != null) cur.percent = row.progress
      // 状态一律同步（含 queued）——此前只在终态时写，排队中的任务会一直显示"进行中"
      if (typeof row.state === 'string') cur.state = row.state
      if (FINISHED.has(row.state)) await onTaskFinished(id, row.state)
    } catch { /* 同步失败不致命：SSE 仍在工作 */ }
  }

  async function onTaskFinished(id: number, state: string) {
    if (settled.has(id)) return     // SSE 的 finished 与补同步可能同时命中终态
    settled.add(id)
    // log 事件已实时累积输出；若该任务没有产生日志事件，回落到 HTTP 读取
    const t = findTask(id)
    if (t && !t.out?.length) {
      try {
        const o = await api.get<{ lines?: string[] }>(API.tasks.output(id) + '?lines=12')
        const cur = findTask(id)
        if (cur) cur.out = (o.lines ?? []).slice(-MAX_OUT_LINES)
      } catch { /* 输出读取失败不阻断状态展示 */ }
    }
    // 成功终态是 'ok'（不是 'done'，后端从不返回 done）——
    // 此处若写 'done' 则刷新分支永不命中，装完软件列表不更新。
    // 升级成功也要刷新可升级清单，否则「有新版」徽标会一直挂着（版本已变但徽标没消）。
    if (state === 'ok') onSucceeded()
    // 全部任务都落终态才断流：多任务并行时不能有一条完成就关掉 SSE
    if (tasks.value.every(x => FINISHED.has(x.state))) stopWatch()
  }

  return {
    tasks, pkgBusy, watchTask, stopWatch, dismissTask, taskBadge, taskStateText,
    findTask, syncTaskOnce, onTaskFinished, MAX_ES_RETRIES,
  }
}
