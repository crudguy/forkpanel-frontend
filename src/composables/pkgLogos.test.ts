import { describe, it, expect, vi, afterEach } from 'vitest'

async function fresh() {
  vi.resetModules()
  return import('./pkgLogos')
}
function jsonRes(body: unknown, ok = true) {
  return Promise.resolve({ ok, status: ok ? 200 : 500, json: async () => body } as Response)
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('loadPkgLogos — 外置 logo 表加载', () => {
  it('拉取 /pkg-logos.json 并缓存：并发只发一次、之后不再请求', async () => {
    const { loadPkgLogos, PKG_LOGOS_PATH } = await fresh()
    const f = vi.fn((_u: string) => jsonRes({ docker: { brand: 'Docker', color: '#2496ED', d: 'M0' } }))
    vi.stubGlobal('fetch', f)

    const [a, b] = await Promise.all([loadPkgLogos(), loadPkgLogos()])
    expect(f).toHaveBeenCalledTimes(1)
    expect(f.mock.calls[0][0]).toBe(PKG_LOGOS_PATH)
    expect(a.docker.brand).toBe('Docker')
    expect(b).toBe(a)

    const c = await loadPkgLogos()
    expect(f).toHaveBeenCalledTimes(1)
    expect(c).toBe(a)
  })

  it('HTTP 失败 reject 且不缓存：下次调用可重试并成功', async () => {
    const { loadPkgLogos } = await fresh()
    const f = vi.fn()
      .mockImplementationOnce(() => jsonRes(null, false))
      .mockImplementationOnce(() => jsonRes({ redis: { brand: 'Redis', color: '#DC382D', d: 'M1' } }))
    vi.stubGlobal('fetch', f)

    await expect(loadPkgLogos()).rejects.toThrow('HTTP 500')
    const ok = await loadPkgLogos()
    expect(ok.redis.brand).toBe('Redis')
    expect(f).toHaveBeenCalledTimes(2)
  })
})
