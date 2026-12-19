/**
 * 计划任务纯规则单测：名称先拦 / 失败徽标不能显示成警告 / 超时范围两处同值 /
 * 执行历史文案不谎报退出码或耗时。
 */
import { describe, it, expect } from 'vitest'
import type { CronRun } from '@/api/types'
import {
  WEBHOOK_EVENTS, TIMEOUT_MIN, TIMEOUT_MAX, TIMEOUT_ERR,
  nameIssue, lastStatusBadge, normalizeEvents, toggleEvent, runStateText, runDuration,
} from './cronModel'

const run = (p: Partial<CronRun> = {}): CronRun => ({
  id: '1', started_at: 0, finished_at: 0, exit_code: 0, output_path: null,
  state: 'ok', ...p,
})

describe('cronModel · 名称先拦（与后端 is_valid_path_segment 同口径）', () => {
  it('空白 / 空格 / 中文 / 点 / 斜杠都拦住，避免等一次 400 才知道规则', () => {
    expect(nameIssue('')).toBe('请填写名称')
    expect(nameIssue('   ')).toBe('请填写名称')
    for (const bad of ['my job', '备份', 'a.b', 'a/b', 'a@b']) expect(nameIssue(bad)).toContain('只允许')
  })

  it('字母数字下划线连字符放行；前后空白先 trim 再判', () => {
    for (const ok of ['backup', 'db_backup-2', 'A1_b-2']) expect(nameIssue(ok)).toBeNull()
    expect(nameIssue('  backup  ')).toBeNull()
  })
})

describe('cronModel · 上次执行徽标', () => {
  it('只有 ok 算成功；exit N / killed / 其它状态一律红色失败', () => {
    expect(lastStatusBadge('ok')).toBe('badge-ok')
    for (const bad of ['exit 1', 'killed：SIGTERM', 'failed', '']) {
      expect(lastStatusBadge(bad)).toBe('badge-danger')
    }
  })
})

describe('cronModel · Webhook 事件勾选', () => {
  it('未知键过滤掉、顺序按后端子集固定（不按点击顺序漂移）', () => {
    expect(normalizeEvents(['failure', 'unknown', 'start'])).toEqual(['start', 'failure'])
    expect(normalizeEvents([])).toEqual([])
  })

  it('toggle 增删互斥，返回已知键且顺序稳定', () => {
    expect(toggleEvent(['success', 'failure'], 'start')).toEqual([...WEBHOOK_EVENTS])
    expect(toggleEvent([...WEBHOOK_EVENTS], 'success')).toEqual(['start', 'failure'])
  })
})

describe('cronModel · 执行历史文案', () => {
  it('state 是真相；exit_code 缺失不谎报成 0', () => {
    expect(runStateText(run({ state: 'ok', exit_code: null }))).toBe('成功 · exit 0')
    expect(runStateText(run({ state: 'failed', exit_code: null }))).toBe('失败 · 无退出码')
    expect(runStateText(run({ state: 'failed', exit_code: 2 }))).toBe('失败 · exit 2')
    expect(runStateText(run({ state: 'running' }))).toBe('running')
  })

  it('未结束不伪造耗时；整分不显示 0s', () => {
    expect(runDuration(run({ started_at: null }))).toBe('—')
    expect(runDuration(run({ finished_at: null }))).toBe('—')
    expect(runDuration(run({ started_at: 100, finished_at: 145 }))).toBe('45s')
    expect(runDuration(run({ started_at: 100, finished_at: 160 }))).toBe('1m')
    expect(runDuration(run({ started_at: 100, finished_at: 205 }))).toBe('1m 45s')
    // 脏数据里 finished 早于 started 时不能出现负耗时
    expect(runDuration(run({ started_at: 200, finished_at: 100 }))).toBe('0s')
  })
})

describe('cronModel · 超时范围单一事实源', () => {
  it('文案带真实上下限（新建与编辑共用，不会一处改一处漏）', () => {
    expect(TIMEOUT_MIN).toBe(1)
    expect(TIMEOUT_MAX).toBe(604800)
    expect(TIMEOUT_ERR).toContain(String(TIMEOUT_MIN))
    expect(TIMEOUT_ERR).toContain(String(TIMEOUT_MAX))
  })
})
