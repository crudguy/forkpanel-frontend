// @vitest-environment jsdom
/**
 * 时区偏好的账号级同步（042）。
 *
 * 这里钉的是**优先级与迁移规则**——它们只看代码读不出来，而且错了不会报错：
 * 一旦把「服务端有值」写成「本机优先」，同一浏览器换人登录就会继承上一个人的
 * 时区；一旦把 null 当成 'local'，老用户的 UTC 偏好在升级那一刻集体丢失。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { api } from '@/api/client'
import { setTimeMode, storedTimeMode, timeMode } from '@/api/types'

vi.mock('@/api/client', () => ({ api: { get: vi.fn(), patch: vi.fn() } }))

const { syncTimePrefFromServer, pushTimePref } = await import('./useTimePref')
const get = vi.mocked(api.get)
const patch = vi.mocked(api.patch)

beforeEach(() => {
  get.mockReset()
  patch.mockReset()
  localStorage.clear()
  setTimeMode('local')
})
afterEach(() => {
  localStorage.clear()
  setTimeMode('local')
})

describe('syncTimePrefFromServer', () => {
  it('服务端有值就以服务端为准，并写回本机（换人登录不继承上一个人的偏好）', async () => {
    setTimeMode('utc')                       // 本机是上一个人留下的 UTC
    get.mockResolvedValue({ time_mode: 'local' })
    await syncTimePrefFromServer()
    expect(timeMode.value).toBe('local')
    expect(storedTimeMode()).toBe('local')   // 本机也一并改成服务端的值
    expect(patch).not.toHaveBeenCalled()     // 服务端已有结论，不该再写
  })

  it('服务端为 null 且本机显式选过 UTC → 回填一次（老用户升级不丢偏好）', async () => {
    setTimeMode('utc')
    get.mockResolvedValue({ time_mode: null })
    patch.mockResolvedValue({ time_mode: 'utc' })
    await syncTimePrefFromServer()
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledWith('/api/v1/user/preferences', { time_mode: 'utc' })
    expect(timeMode.value).toBe('utc')       // 回填不等于重置
  })

  it('服务端为 null 且本机是默认 local → 不写库（不留无信息的记录）', async () => {
    get.mockResolvedValue({ time_mode: null })
    await syncTimePrefFromServer()
    expect(patch).not.toHaveBeenCalled()
    expect(timeMode.value).toBe('local')
  })

  it('拉取失败向上抛（由调用方降级为「沿用本机设置」并留 warn，不在这里吞掉）', async () => {
    get.mockRejectedValue(new Error('boom'))
    await expect(syncTimePrefFromServer()).rejects.toThrow('boom')
  })
})

describe('pushTimePref', () => {
  it('把选择写到服务端，失败向上抛（调用方要给可见提示）', async () => {
    patch.mockResolvedValue({ time_mode: 'utc' })
    await pushTimePref('utc')
    expect(patch).toHaveBeenCalledWith('/api/v1/user/preferences', { time_mode: 'utc' })

    patch.mockRejectedValue(new Error('network'))
    await expect(pushTimePref('local')).rejects.toThrow('network')
  })
})
