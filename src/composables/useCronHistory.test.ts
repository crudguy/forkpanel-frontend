/**
 * 执行历史弹窗 composable 单测 + 视图接线守卫。
 *
 * 关键钉住：错误落在弹窗内（页面级 error 会被遮罩挡住）、关闭时清空、统一弹窗出口。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'

const { closeMock, useModalMock } = vi.hoisted(() => ({
  closeMock: vi.fn(),
  // 显式声明 useModal 的三个参数，否则 mock.calls[0][2] 会被推断成空元组（TS2493）
  useModalMock: vi.fn(
    (_isOpen: () => boolean, _box: unknown, _onClose: () => void) => ({ close: closeMock }),
  ),
}))
vi.mock('@/api/client', () => ({
  api: { get: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))
vi.mock('@/composables/useModal', () => ({ useModal: useModalMock }))

const { api } = await import('@/api/client')
const { API } = await import('@/api/endpoints')
const { useCronHistory } = await import('./useCronHistory')

beforeEach(() => { vi.clearAllMocks() })

describe('useCronHistory · 打开与刷新', () => {
  it('按契约路径拉取并渲染；busy 复位', async () => {
    const rows = [{ id: '7', state: 'ok', exit_code: 0, started_at: 1, finished_at: 2 }]
    vi.mocked(api.get).mockResolvedValue(rows)
    const h = useCronHistory<{ id: string }>()
    await h.openHistory({ id: 'backup' })
    expect(api.get).toHaveBeenCalledWith(API.cron.runs('backup'))
    expect(h.historyRuns.value).toEqual(rows)
    expect(h.historyJob.value).toEqual({ id: 'backup' })
    expect(h.historyBusy.value).toBe(false)
    expect(h.historyErr.value).toBe('')

    vi.mocked(api.get).mockResolvedValue([])
    await h.refreshHistory()
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(h.historyRuns.value).toEqual([])
  })

  it('请求失败：错误落弹窗内、旧记录清空，busy 复位', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('无权限'))
    const h = useCronHistory<{ id: string }>()
    await h.openHistory({ id: 'x' })
    expect(h.historyErr.value).toBe('无权限')
    expect(h.historyRuns.value).toEqual([])
    expect(h.historyBusy.value).toBe(false)
  })

  it('无当前任务时 refreshHistory 不发请求', async () => {
    const h = useCronHistory<{ id: string }>()
    await h.refreshHistory()
    expect(api.get).not.toHaveBeenCalled()
  })
})

describe('useCronHistory · 关闭', () => {
  it('关闭清空任务/记录/错误，统一弹窗出口来自 useModal', async () => {
    vi.mocked(api.get).mockResolvedValue([{ id: '7', state: 'ok' }])
    const h = useCronHistory<{ id: string }>()
    await h.openHistory({ id: 'x' })
    h.closeHistory()
    expect(h.historyJob.value).toBeNull()
    expect(h.historyRuns.value).toEqual([])
    expect(h.historyErr.value).toBe('')
    // useModal 的第三个参数是关闭回调：X / 遮罩 / 取消都走它，离场动画与焦点返还才一致
    expect(useModalMock).toHaveBeenCalledTimes(1)
    expect(useModalMock.mock.calls[0][2]).toBe(h.closeHistory)
    expect(h.closeHistoryModal).toBe(closeMock)
  })
})

describe('CronView · 执行历史接线守卫', () => {
  const SRC = readFileSync(new URL('../views/CronView.vue', import.meta.url), 'utf8')
  const SCRIPT = SRC.slice(0, SRC.indexOf('\n<template>'))
  const TEMPLATE = SRC.slice(SRC.indexOf('<template>'), SRC.lastIndexOf('</template>'))
  const count = (s: string, needle: string) => s.split(needle).length - 1

  it('历史状态与动作只从 useCronHistory 接线一次', () => {
    expect(count(SCRIPT, 'useCronHistory<Job>()')).toBe(1)
    for (const needle of [
      'async function openHistory', 'const historyRuns = ref', 'const historyBox = ref',
      'API.cron.runs(',
    ]) expect(SCRIPT, needle).not.toContain(needle)
  })

  it('模板仍绑定同一批历史弹窗名字与常驻说明', () => {
    for (const needle of [
      'v-if="historyJob"', 'ref="historyBox"', '@click.self="closeHistoryModal"',
      'v-for="r in historyRuns"', 'runStateText(r)', 'runDuration(r)',
      '系统 crontab 自动执行不经过面板',
    ]) expect(TEMPLATE, needle).toContain(needle)
  })
})
