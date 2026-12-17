/**
 * fetchAllPages：服务端分页表「全部」档位的逐页合并。
 *
 * 重点钉住：已知总数时按 total 收尾、无总数时按「取满」延续、触顶必须回报
 * truncated（静默截断会假装已全量），以及已知 total 始终回传不被后续页覆盖。
 */
import { describe, it, expect, vi } from 'vitest'
import { fetchAllPages, ALL_PAGES_MAX_ROWS } from './fetchAllPages'

function paged<T>(all: T[], total: number | undefined) {
  const fetchPage = vi.fn(async (page: number) => {
    const start = (page - 1) * 10
    const items = all.slice(start, start + 10)
    return { items, total }
  })
  return fetchPage
}

describe('fetchAllPages', () => {
  it('已知总数：按 total 翻页并合并，total 一并回传', async () => {
    const all = Array.from({ length: 25 }, (_, i) => i)
    const fetchPage = paged(all, 25)
    const r = await fetchAllPages({ chunk: 10, fetchPage })
    expect(r.rows).toEqual(all)
    expect(r.total).toBe(25)
    expect(r.truncated).toBe(false)
    expect(fetchPage).toHaveBeenCalledTimes(3)
  })

  it('总数刚好整除：不多拉一页空页', async () => {
    const all = Array.from({ length: 20 }, (_, i) => i)
    const fetchPage = paged(all, 20)
    const r = await fetchAllPages({ chunk: 10, fetchPage })
    expect(r.rows).toEqual(all)
    expect(r.truncated).toBe(false)
    expect(fetchPage).toHaveBeenCalledTimes(2)
  })

  it('无总数：取满则继续，取不满即末页', async () => {
    const all = Array.from({ length: 23 }, (_, i) => i)
    const fetchPage = paged(all, undefined)
    const r = await fetchAllPages({ chunk: 10, fetchPage })
    expect(r.rows).toEqual(all)
    expect(r.total).toBeUndefined()
    expect(r.truncated).toBe(false)
    expect(fetchPage).toHaveBeenCalledTimes(3)
  })

  it('已知总数超过上限：只取前 max 行并标 truncated', async () => {
    const all = Array.from({ length: 100 }, (_, i) => i)
    const fetchPage = paged(all, 100)
    const r = await fetchAllPages({ chunk: 10, fetchPage, max: 25 })
    expect(r.rows).toEqual(all.slice(0, 25))
    expect(r.total).toBe(100)
    expect(r.truncated).toBe(true)
    expect(fetchPage).toHaveBeenCalledTimes(3)
  })

  it('已知总数恰好等于上限：truncated 为 false', async () => {
    const all = Array.from({ length: 20 }, (_, i) => i)
    const fetchPage = paged(all, 20)
    const r = await fetchAllPages({ chunk: 10, fetchPage, max: 20 })
    expect(r.rows).toEqual(all)
    expect(r.truncated).toBe(false)
  })

  it('无总数触顶：最后一批取满即保守标 truncated', async () => {
    const all = Array.from({ length: 100 }, (_, i) => i)
    const fetchPage = paged(all, undefined)
    const r = await fetchAllPages({ chunk: 10, fetchPage, max: 20 })
    expect(r.rows).toEqual(all.slice(0, 20))
    expect(r.truncated).toBe(true)
  })

  it('无总数且最后一批取不满时触顶：不算截断', async () => {
    const all = Array.from({ length: 7 }, (_, i) => i)
    const fetchPage = vi.fn(async () => ({ items: all }))
    const r = await fetchAllPages({ chunk: 10, fetchPage, max: 10 })
    expect(r.rows).toEqual(all)
    expect(r.truncated).toBe(false)
  })

  it('数据在翻页间变少（取不满且少于 total）也能收尾，不死循环', async () => {
    let call = 0
    const fetchPage = vi.fn(async () => {
      call++
      return { items: call === 1 ? [1, 2, 3, 4, 5] : [], total: 50 }
    })
    const r = await fetchAllPages({ chunk: 10, fetchPage })
    expect(r.rows).toEqual([1, 2, 3, 4, 5])
    expect(r.total).toBe(50)
    expect(r.truncated).toBe(false)
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })

  it('默认上限是统一硬顶', () => {
    expect(ALL_PAGES_MAX_ROWS).toBe(2000)
  })
})
