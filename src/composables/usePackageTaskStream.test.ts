/**
 * 软件安装/卸载/升级任务的 SSE 进度条单测 + 视图接线守卫。
 *
 * 重点钉住四条「错了会静默走偏」的历史教训：终态是 ok 不是 done、progress/log
 * 必须把 queued 纠正成 running、连上后补同步兜住时间差、终态按 id 去重。
 * 真 composable + 伪 EventSource 跑事件，纯读源码守卫证明不了事件真的落到行上。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { ref } from 'vue'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))

const { api } = await import('@/api/client')
const { API } = await import('@/api/endpoints')
const { TASK_FINISHED, taskStateBadge, taskStateLabel } = await import('@/api/types')
const { usePackageTaskStream, MAX_OUT_LINES } = await import('./usePackageTaskStream')
// 重连上限的唯一出处（SSE 生命周期统一到 useEventStream 后不再各自定义一份）
const { MAX_ES_RETRIES } = await import('./useEventStream')

class FakeES {
  static last: FakeES | null = null
  static instances: FakeES[] = []
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  listeners: Record<string, (ev: MessageEvent) => void> = {}
  closed = false
  url: string
  constructor(url: string) {
    this.url = url
    FakeES.last = this
    FakeES.instances.push(this)
  }
  addEventListener(t: string, fn: (ev: MessageEvent) => void) { this.listeners[t] = fn }
  close() { this.closed = true }
  emit(t: string, data: unknown) {
    this.listeners[t]?.({ data: typeof data === 'string' ? data : JSON.stringify(data) } as MessageEvent)
  }
}
vi.stubGlobal('EventSource', FakeES)

function make(onSucceeded = vi.fn()) {
  const error = ref('')
  return { m: usePackageTaskStream({ error, onSucceeded }), error, onSucceeded }
}

beforeEach(() => {
  vi.clearAllMocks()
  FakeES.last = null
  FakeES.instances = []
  // 补同步默认查无任务：测试事件本身时不被 HTTP 回填干扰
  vi.mocked(api.get).mockResolvedValue([])
})

describe('usePackageTaskStream · 常量与共享词表', () => {
  it('重连上限与日志保留行数是正数', () => {
    expect(MAX_ES_RETRIES).toBeGreaterThan(0)
    expect(MAX_OUT_LINES).toBeGreaterThan(0)
  })

  it('徽标/文案直接走共享词表，与任务中心同口径', () => {
    const { m } = make()
    expect(m.taskBadge('running')).toBe(taskStateBadge('running'))
    expect(m.taskStateText('ok')).toBe(taskStateLabel('ok'))
  })
})

describe('usePackageTaskStream · 入队与并行门控', () => {
  it('watchTask 建 queued 行并订阅全局任务流（同一 URL）', () => {
    const { m } = make()
    m.watchTask(7, 'nginx', '安装 nginx')
    expect(m.tasks.value).toEqual([
      { id: 7, pkg: 'nginx', label: '安装 nginx', state: 'queued', percent: 0, out: [] },
    ])
    expect(FakeES.last?.url).toBe(API.events.tasks())
  })

  it('重复 task_id 幂等（后端合并提交，前端不插重复行）', () => {
    const { m } = make()
    m.watchTask(7, 'nginx', '安装 nginx')
    m.watchTask(7, 'nginx', '安装 nginx')
    expect(m.tasks.value).toHaveLength(1)
  })

  it('多任务复用同一条 SSE，绝不重开；pkgBusy 只禁同一个包', () => {
    const { m } = make()
    m.watchTask(1, 'nginx', '安装 nginx')
    m.watchTask(2, 'redis', '安装 redis')
    expect(FakeES.instances).toHaveLength(1)
    expect(m.pkgBusy('nginx')).toBe(true)
    expect(m.pkgBusy('redis')).toBe(true)
    expect(m.pkgBusy('caddy')).toBe(false)

    FakeES.last!.emit('finished', { id: 1, state: 'failed' })
    expect(m.pkgBusy('nginx')).toBe(false)
    expect(m.pkgBusy('redis')).toBe(true)
  })
})

describe('usePackageTaskStream · SSE 事件落行', () => {
  it('progress 更新百分比并把 queued 纠正成 running', () => {
    const { m } = make()
    m.watchTask(1, 'nginx', '安装 nginx')
    FakeES.last!.emit('progress', { id: 1, percent: 42 })
    expect(m.tasks.value[0].percent).toBe(42)
    expect(m.tasks.value[0].state).toBe('running')
    // 未知 id 与坏帧都丢弃，不炸也不改现有行
    FakeES.last!.emit('progress', { id: 999, percent: 99 })
    FakeES.last!.emit('progress', '{bad json')
    expect(m.tasks.value[0].percent).toBe(42)
  })

  it('log 累积输出、纠正状态，且只留尾部 MAX_OUT_LINES 行', () => {
    const { m } = make()
    m.watchTask(1, 'nginx', '安装 nginx')
    for (let i = 0; i < MAX_OUT_LINES + 4; i++) FakeES.last!.emit('log', { id: 1, line: `L${i}` })
    expect(m.tasks.value[0].state).toBe('running')
    expect(m.tasks.value[0].out).toHaveLength(MAX_OUT_LINES)
    expect(m.tasks.value[0].out![0]).toBe('L4')
    expect(m.tasks.value[0].out!.at(-1)).toBe(`L${MAX_OUT_LINES + 3}`)
  })

  it('finished 落终态；SSE 与补同步重复命中只刷一次（settled 去重）', async () => {
    const { m, onSucceeded } = make()
    m.watchTask(1, 'nginx', '安装 nginx')
    FakeES.last!.emit('finished', { id: 1, state: 'ok' })
    await vi.waitFor(() => expect(onSucceeded).toHaveBeenCalledTimes(1))
    await m.onTaskFinished(1, 'ok')
    expect(onSucceeded).toHaveBeenCalledTimes(1)
  })
})

describe('usePackageTaskStream · 成功终态刷新', () => {
  it("只有 'ok' 触发刷新，'done' 不会（后端从不返回 done）", async () => {
    // 用两个 id：同一个 id 第二次会被 settled 去重，测不到终态判据本身
    const { m, onSucceeded } = make()
    m.watchTask(1, 'nginx', 'x')
    await m.onTaskFinished(1, 'done')
    expect(onSucceeded).not.toHaveBeenCalled()
    m.watchTask(2, 'redis', 'y')
    await m.onTaskFinished(2, 'ok')
    expect(onSucceeded).toHaveBeenCalledTimes(1)
  })

  it('无日志事件时回落 HTTP 读输出，只留尾部', async () => {
    vi.mocked(api.get).mockResolvedValue({ lines: ['a', 'b', 'c'] })
    const { m } = make()
    m.watchTask(1, 'nginx', 'x')
    await m.onTaskFinished(1, 'fail')
    expect(api.get).toHaveBeenCalledWith(expect.stringContaining('?lines=12'))
    expect(m.tasks.value[0].out).toEqual(['a', 'b', 'c'])
  })

  it('已有日志则不读 output（实时日志优先）', async () => {
    const { m } = make()
    m.watchTask(1, 'nginx', 'x')
    FakeES.last!.emit('log', { id: 1, line: '实时行' })
    vi.mocked(api.get).mockClear()
    await m.onTaskFinished(1, 'ok')
    expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining('?lines=12'))
    expect(m.tasks.value[0].out).toEqual(['实时行'])
  })

  it('全部任务终态才断流；一条完成不关 SSE', async () => {
    const { m } = make()
    m.watchTask(1, 'nginx', 'a')
    m.watchTask(2, 'redis', 'b')
    const es = FakeES.last!
    // 走真实事件路径：finished 会先写 t.state，再调用终态处理
    es.emit('finished', { id: 1, state: 'ok' })
    await vi.waitFor(() => expect(m.tasks.value[0].state).toBe('ok'))
    expect(es.closed).toBe(false)
    es.emit('finished', { id: 2, state: 'failed' })
    await vi.waitFor(() => expect(m.tasks.value[1].state).toBe('failed'))
    expect(es.closed).toBe(true)
  })
})

describe('usePackageTaskStream · HTTP 补同步', () => {
  it('把 queued/running 与进度一起同步（不只在终态写）', async () => {
    vi.mocked(api.get).mockResolvedValue([{ id: 1, state: 'running', progress: 30 }])
    const { m } = make()
    m.watchTask(1, 'nginx', 'x')
    await vi.waitFor(() => expect(m.tasks.value[0].state).toBe('running'))
    expect(m.tasks.value[0].percent).toBe(30)
  })

  it('补同步命中终态也走刷新与断流', async () => {
    vi.mocked(api.get).mockResolvedValue([{ id: 1, state: 'ok', progress: 100 }])
    const { m, onSucceeded } = make()
    m.watchTask(1, 'nginx', 'x')
    await vi.waitFor(() => expect(onSucceeded).toHaveBeenCalled())
    expect(FakeES.last?.closed).toBe(true)
  })
})

describe('usePackageTaskStream · 断线与关闭', () => {
  it('重连上限内不报错；超限写错误文案但不清空列表，并对 pending 补同步', async () => {
    const { m, error } = make()
    m.watchTask(1, 'nginx', '安装 nginx')
    const es = FakeES.last!
    for (let i = 0; i < MAX_ES_RETRIES; i++) es.onerror?.()
    expect(error.value).toBe('')
    expect(es.closed).toBe(false)

    vi.mocked(api.get).mockClear()
    es.onerror?.()
    expect(es.closed).toBe(true)
    expect(error.value).toContain(String(MAX_ES_RETRIES))
    expect(error.value).toContain('安装 nginx')
    expect(m.tasks.value).toHaveLength(1)   // 不清空，用户正在看的任务还在
    expect(api.get).toHaveBeenCalled()       // 尽力补一次真实状态
  })

  it('onopen 重置重试计数（偶发抖动不算连续失败）', () => {
    const { m, error } = make()
    m.watchTask(1, 'nginx', 'x')
    const es = FakeES.last!
    for (let i = 0; i < MAX_ES_RETRIES; i++) es.onerror?.()
    es.onopen?.()
    es.onerror?.()
    expect(error.value).toBe('')
  })

  it('stopWatch 关流；dismissAll 清空任务行并关流', () => {
    const { m } = make()
    m.watchTask(1, 'nginx', 'x')
    const es = FakeES.last!
    m.dismissAll()
    expect(m.tasks.value).toHaveLength(0)
    expect(es.closed).toBe(true)

    m.watchTask(2, 'redis', 'y')
    const es2 = FakeES.last!
    expect(es2.closed).toBe(false)
    m.stopWatch()
    expect(es2.closed).toBe(true)
  })
})

describe('ServicesView · 任务条接线守卫', () => {
  const SRC = readFileSync(new URL('../views/ServicesView.vue', import.meta.url), 'utf8')
  const SCRIPT = SRC.slice(0, SRC.indexOf('\n<template>'))
    .replace(/^[ \t]*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  const TEMPLATE = SRC.slice(SRC.indexOf('<template>'), SRC.lastIndexOf('</template>'))
  const count = (s: string, needle: string) => s.split(needle).length - 1

  it('任务流只从 usePackageTaskStream 接线一次，视图不再另写一份', () => {
    expect(count(SCRIPT, 'usePackageTaskStream(')).toBe(1)
    for (const needle of [
      'new EventSource(', 'function watchTask(', 'function syncTaskOnce(',
      'function openTaskStream(', 'function findTask(', 'const settled', 'interface TaskWatch',
    ]) expect(SCRIPT, needle).not.toContain(needle)
    expect(SCRIPT).toContain('onSucceeded: () => { loadPackages(true); loadUpgradable(); load(); void auth.refreshCapabilities() }')
    expect(SCRIPT).toContain('onUnmounted(stopWatch)')
  })

  it('模板用 PackageTaskDialog 展示进度，不再内联页面顶部任务条', () => {
    for (const needle of [
      '<PackageTaskDialog', ':tasks="tasks"', '@close="dismissAll"', 'pkgBusy(p.name)',
    ]) expect(TEMPLATE, needle).toContain(needle)
    for (const needle of [
      'class="card taskstrip"', 'v-for="t in tasks"', 'taskBadge(t.state)', 'dismissTask',
    ]) expect(TEMPLATE, needle).not.toContain(needle)
  })
})
