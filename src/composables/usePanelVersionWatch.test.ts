// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { api } from '@/api/client'
import { versionSignature, usePanelVersionWatch } from './usePanelVersionWatch'
import { reloadOnce } from './serviceResume'

vi.mock('@/api/client', () => ({ api: { get: vi.fn() } }))

type Resp = { app: string; build?: string }

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(api.get).mockReset()
})
afterEach(() => {
  vi.useRealTimers()
})

/** 按序喂探测结果，喂完保持最后一个（轮询链会一直跑）。 */
function feed(...responses: Array<Resp | Error>) {
  let i = 0
  vi.mocked(api.get).mockImplementation(async () => {
    const r = responses[Math.min(i++, responses.length - 1)]
    if (r instanceof Error) throw r
    return r as never
  })
}

describe('versionSignature —— 签名口径', () => {
  it('app 与 build 都参与，缺字段归一化为空串', () => {
    expect(versionSignature({ app: '0.1.0', build: 'aaa' })).toBe('0.1.0@aaa')
    expect(versionSignature({ app: '0.1.0' })).toBe('0.1.0@')
    expect(versionSignature(undefined)).toBe('@')
    expect(versionSignature(null)).toBe('@')
  })

  it('版本号相同但 build 不同也算升级（同版本重建发行包）', () => {
    expect(versionSignature({ app: '0.1.0', build: 'old' }))
      .not.toBe(versionSignature({ app: '0.1.0', build: 'new' }))
  })
})

describe('usePanelVersionWatch —— 自动刷新判据', () => {
  it('首探只建基线，同版本不刷新；版本变化后刷新恰好一次', async () => {
    feed(
      { app: '0.1.0', build: 'aaa' },
      { app: '0.1.0', build: 'aaa' },
      { app: '0.2.0', build: 'bbb' },
      { app: '0.2.0', build: 'bbb' },
    )
    const onReload = vi.fn()
    usePanelVersionWatch({ onReload, intervalMs: 1000 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(onReload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(onReload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(onReload).toHaveBeenCalledTimes(1)
    // 刷新后签名已更新为 new，后续探测不得反复触发（页面刷新是破坏性动作）
    await vi.advanceTimersByTimeAsync(1000)
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('升级期间探测失败不刷新，恢复后仍能识别新版本', async () => {
    feed(
      { app: '0.1.0', build: 'aaa' },
      new Error('service down'),
      { app: '0.2.0', build: 'bbb' },
    )
    const onReload = vi.fn()
    usePanelVersionWatch({ onReload, intervalMs: 1000 })
    await vi.advanceTimersByTimeAsync(1000) // 首探：建基线
    await vi.advanceTimersByTimeAsync(1000) // 二探：服务断连
    expect(onReload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000) // 三探：恢复且版本已变
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('探针打的是公开 /version 端点，不依赖登录态', async () => {
    feed({ app: '0.1.0', build: 'aaa' })
    usePanelVersionWatch({ intervalMs: 1000 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.get).toHaveBeenCalledWith('/api/v1/version')
  })
})

describe('reloadOnce —— 全局刷新去重', () => {
  it('去重窗口内多次调用只刷一次；窗口过后可再次刷新', () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    sessionStorage.clear()
    reloadOnce()
    reloadOnce()
    expect(reload).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 31_000)
    reloadOnce()
    expect(reload).toHaveBeenCalledTimes(2)
  })
})
