/**
 * 计划任务提交动作单测 + 视图接线守卫。
 *
 * 钉住：手动执行拿到 task_id（视图要渲染真链接）、Webhook 探测用表单里的地址、
 * 三种 busy 各自独立，失败只写页面错误条不误报成功。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { ref } from 'vue'

vi.mock('@/api/client', () => ({
  api: { post: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { API } = await import('@/api/endpoints')
const { useCronActions } = await import('./useCronActions')

/** error/note/reload 是注入的 deps，不是 composable 的返回值——测试得自己留着断言。 */
function make(url = 'https://hook.example/x') {
  const error = ref('')
  const note = ref('')
  const reload = vi.fn()
  const m = useCronActions<{ id: string }>({ error, note, webhookUrl: () => url, reload })
  return { m, error, note, reload }
}

beforeEach(() => { vi.clearAllMocks() })

describe('useCronActions · 手动执行', () => {
  it('POST run 后记下 task_id、重拉列表；提示只留纯文本（链接由视图渲染）', async () => {
    vi.mocked(api.post).mockResolvedValue({ task_id: 42, created: true })
    const { m, note, reload } = make()
    await m.runNow({ id: 'backup' })
    expect(api.post).toHaveBeenCalledWith(API.cron.run('backup'), {})
    expect(m.lastTaskId.value).toBe(42)
    expect(note.value).toBe('已提交执行「backup」（任务 #42）')
    expect(note.value).not.toContain('<a')   // 纯文本，不塞 HTML
    expect(reload).toHaveBeenCalled()
    expect(m.runBusy.value).toBeNull()
  })

  it('重复提交清掉上一次 task_id；失败写 error 且不重拉', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('权限不足'))
    const { m, error, reload } = make()
    m.lastTaskId.value = 7
    await m.runNow({ id: 'x' })
    expect(m.lastTaskId.value).toBeNull()
    expect(error.value).toBe('权限不足')
    expect(reload).not.toHaveBeenCalled()
    expect(m.runBusy.value).toBeNull()
  })
})

describe('useCronActions · Webhook 探测 / 触发', () => {
  it('探测读表单里的地址（自行 trim，不再另填），成功有 toast 与提示', async () => {
    vi.mocked(api.post).mockResolvedValue({})
    const { m, note } = make(' https://hook.example/x ')
    await m.testWebhook()
    expect(api.post).toHaveBeenCalledWith(API.cron.webhookTest(), { url: 'https://hook.example/x' })
    expect(note.value).toBe('Webhook「https://hook.example/x」探测成功')
    expect(toast).toHaveBeenCalledWith('Webhook 探测成功')
    expect(m.webhookBusy.value).toBe(false)
  })

  it('空地址不发请求（按钮也已 disabled，这里再兜一道）', async () => {
    const { m } = make('  ')
    await m.testWebhook()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('触发走 per-job 端点；失败写 error，busy 复位', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('no hook'))
    const { m, error } = make()
    await m.triggerWebhook({ id: 'backup' })
    expect(api.post).toHaveBeenCalledWith(API.cron.webhookTrigger('backup'), {})
    expect(error.value).toBe('no hook')
    expect(m.trigBusy.value).toBeNull()
  })

  it('三种 busy 互不掩盖：执行中不挡 Webhook 探测', async () => {
    let resolveRun!: (v: unknown) => void
    vi.mocked(api.post).mockImplementationOnce(() => new Promise(r => { resolveRun = r }))
      .mockResolvedValueOnce({})
    const { m } = make('https://h')
    const p = m.runNow({ id: 'a' })
    expect(m.runBusy.value).toBe('a')
    await m.testWebhook()
    expect(m.webhookBusy.value).toBe(false)
    resolveRun({ task_id: 1 })
    await p
  })
})

describe('CronView · 提交动作接线守卫', () => {
  const SRC = readFileSync(new URL('../views/CronView.vue', import.meta.url), 'utf8')
  const SCRIPT = SRC.slice(0, SRC.indexOf('\n<template>'))
    .replace(/^[ \t]*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  const TEMPLATE = SRC.slice(SRC.indexOf('<template>'), SRC.lastIndexOf('</template>'))
  const count = (s: string, needle: string) => s.split(needle).length - 1

  it('动作只从 composable 接线一次，视图不再另写一份', () => {
    expect(count(SCRIPT, 'useCronActions<Job>(')).toBe(1)
    for (const needle of [
      'async function runNow', 'async function testWebhook', 'async function triggerWebhook',
      'API.cron.run(', 'API.cron.webhookTest(', 'API.cron.webhookTrigger(',
    ]) expect(SCRIPT, needle).not.toContain(needle)
    expect(SCRIPT).toContain('webhookUrl: () => form.value.webhook_url.trim()')
    expect(SCRIPT).toContain('reload: load')
  })

  it('三头对齐锚点仍在视图（不因拆分失效）', () => {
    expect(SCRIPT).toContain('interface Job {')
    expect(SCRIPT).toContain('function defaultForm()')
    expect(SCRIPT).toContain('const editForm = ref(')
    expect(count(SRC, 'supported(CAP.SCHEDULER_MANAGE)')).toBe(2)
  })

  it('模板仍绑定同一批动作名字', () => {
    for (const needle of [
      '@click="runNow(j)"', 'lastTaskId', 'testWebhook', 'triggerWebhook(edit)',
      'trigBusy === edit?.id', 'webhookBusy',
    ]) expect(TEMPLATE, needle).toContain(needle)
  })
})
