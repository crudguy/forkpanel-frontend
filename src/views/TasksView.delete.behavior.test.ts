// @vitest-environment jsdom
/**
 * 任务中心记录删除 / 一键清理的可观察行为。
 * 判据盯住两条红线：① 运行/排队中不可删；② 只发 DELETE / POST clear，
 * 绝不触发对 output_path 产物文件的删除。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import TasksView from './TasksView.vue'
import { mountView, capsAllOk, type Mounted } from '@/test/mount'
import { fakeError, type FakeRoute } from '@/test/apiFake'
import { API } from '@/api/endpoints'
import { withToastHost, clearToasts, toastTexts, buttonByText } from '@/test/toastHarness'

const PERMS = ['task.view', 'task.manage', 'system.view']

function task(over: Record<string, unknown> = {}) {
  return {
    id: 7, key: 'backup.daily', kind: 'backup', state: 'ok', progress: 100,
    started_at: 1, finished_at: 2, exit_code: 0, output_path: '/var/lib/forkpanel/backups/a.db',
    ...over,
  }
}

function mount(routes: Record<string, FakeRoute>): Promise<Mounted> {
  return mountView({ component: withToastHost(TasksView), caps: capsAllOk(), perms: PERMS, routes })
}

function dialog(title: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('.mask')]
    .find((mask) => mask.querySelector('.modal-title')?.textContent?.trim() === title) ?? null
}

function confirm(mask: HTMLElement) {
  mask.querySelector<HTMLButtonElement>('.modal-actions .btn-danger')?.click()
}

beforeEach(clearToasts)

describe('任务记录删除 / 一键清理', () => {
  it('终态任务有删除按钮，运行中只给取消、不给删除', async () => {
    const m = await mount({
      [API.tasks.list()]: [task({ id: 7, state: 'ok' }), task({ id: 8, state: 'running', progress: 30 })],
    })
    expect(m.host.querySelector('button[aria-label="删除任务 #7"]')).not.toBeNull()
    expect(m.host.querySelector('button[aria-label="删除任务 #8"]'), '运行中不可删').toBeNull()
    expect(buttonByText(m.host, '取消')).toBeTruthy()
    m.fake.assertClean(); m.cleanup()
  })

  it('删除单条：确认后 DELETE，toast 说明不动产物，随后重载列表', async () => {
    let lists = 0
    const m = await mount({
      [API.tasks.list()]: () => {
        lists += 1
        return lists === 1 ? [task({ state: 'failed' })] : []
      },
      [API.tasks.remove(7)]: { id: 7, deleted: true },
    })
    m.host.querySelector<HTMLButtonElement>('button[aria-label="删除任务 #7"]')!.click()
    await m.flush()
    const mask = dialog('删除任务记录')
    expect(mask, '危险动作必须二次确认').not.toBeNull()
    expect(mask!.textContent).toContain('不会删除')
    confirm(mask!)
    await m.flush()

    expect(m.fake.count(API.tasks.remove(7), 'DELETE')).toBe(1)
    expect(toastTexts().some((t) => t.includes('已删除任务 #7') && t.includes('不影响备份'))).toBe(true)
    expect(m.fake.count(API.tasks.list(), 'GET')).toBe(2)
    m.fake.assertClean(); m.cleanup()
  })

  it('一键清理已结束：确认后 POST clear并重载', async () => {
    let lists = 0
    const m = await mount({
      [API.tasks.list()]: () => {
        lists += 1
        return lists === 1 ? [task({ state: 'ok' })] : []
      },
      [API.tasks.clear()]: { deleted: 1 },
    })
    buttonByText(m.host, '清理已结束').click()
    await m.flush()
    const mask = dialog('清理已结束任务')
    expect(mask, '批量清理必须二次确认').not.toBeNull()
    confirm(mask!)
    await m.flush()

    expect(m.fake.count(API.tasks.clear(), 'POST')).toBe(1)
    expect(toastTexts().some((t) => t.includes('已清理 1 条') && t.includes('不影响备份'))).toBe(true)
    expect(m.fake.count(API.tasks.list(), 'GET')).toBe(2)
    m.fake.assertClean(); m.cleanup()
  })

  it('删除失败：落 toast，不占用列表顶部错误条', async () => {
    const m = await mount({
      [API.tasks.list()]: [task({ state: 'ok' })],
      [API.tasks.remove(7)]: fakeError(404, 10004, 'task 7 not found'),
    })
    m.host.querySelector<HTMLButtonElement>('button[aria-label="删除任务 #7"]')!.click()
    await m.flush()
    confirm(dialog('删除任务记录')!)
    await m.flush()

    expect(toastTexts().some((t) => t.startsWith('删除任务失败：'))).toBe(true)
    expect(m.host.querySelector('.err')).toBeNull()
    m.fake.assertClean(); m.cleanup()
  })
})
