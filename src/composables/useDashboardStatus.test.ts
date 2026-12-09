/**
 * 概览运行状态磁贴（从 DashboardView 抽离）。
 *
 * 钉住四个「失败不能装成正常」的口径：单路失败只影响自己的磁贴；容器不可用时不
 * 调用 list（避免 501 污染控制台）；证书能力不支持时根本不请求；重试入口仍然可用。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { CapabilityMap } from '@/api/types'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))

const { api } = await import('@/api/client')
const { CAP } = await import('@/api/types')
const { API } = await import('@/api/endpoints')
const { useAuthStore } = await import('@/stores/auth')
const { useDashboardStatus } = await import('./useDashboardStatus')

const cap = (supported: boolean, reason: string | null = null) =>
  ({ supported, backend: null, reason })

function setup(caps: CapabilityMap = {}) {
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.capabilities = caps
  return { auth, m: useDashboardStatus() }
}

const urls: string[] = []

beforeEach(() => {
  vi.clearAllMocks()
  urls.length = 0
  vi.mocked(api.get).mockImplementation(async (url: string) => {
    urls.push(url)
    if (url === API.services.list()) {
      return { services: [{ state: 'active' }, { state: 'failed' }, { state: 'inactive' }] }
    }
    if (url === API.containers.list()) return [{ state: 'running' }, { state: 'exited' }]
    if (url === API.sites.list()) {
      return [
        { enabled: true, deployed: true, waf_enabled: true },
        { enabled: false, deployed: false, waf_enabled: false },
      ]
    }
    if (url === API.backups.list()) {
      return [{ id: 1, kind: 'full', last_result: 'fail', last_run_at: 1, enabled: true }]
    }
    if (url === API.certs.list()) {
      return [{ id: 1, domain: 'a.com', days_left: 3 }]
    }
    throw new Error('unexpected ' + url)
  })
})

describe('loadStatus：四路独立抓取', () => {
  it('全部成功：磁贴数字与 WAF 明细同源', async () => {
    const { m } = setup({
      [CAP.CONTAINER_VIEW]: cap(true),
      [CAP.CONTAINER_MANAGE]: cap(true),
    })
    await m.loadStatus()
    expect(m.svc.value).toEqual({ total: 3, active: 1, failed: 1, ok: true })
    expect(m.ct.value).toEqual({ total: 2, running: 1, ok: true })
    expect(m.site.value).toEqual({ total: 2, enabled: 1, ok: true })
    expect(m.wafSites.value).toHaveLength(2)
    expect(m.bk.value.total).toBe(1)
    expect(m.bk.value.fail).toBe(1)
    expect(m.statusErr.value).toBe('')
  })

  it('单路失败（站点）：只有站点磁贴进错误态，其他仍成功', async () => {
    const { m } = setup({})
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === API.services.list()) return { services: [{ state: 'active' }] }
      if (url === API.sites.list()) throw new Error('boom')
      if (url === API.backups.list()) return []
      throw new Error('unexpected ' + url)
    })
    await m.loadStatus()
    expect(m.siteErr.value).toBe('boom')
    expect(m.svc.value.ok).toBe(true)
    expect(m.bk.value.ok).toBe(true)
    expect(m.statusErr.value).toBe('boom')
    expect(m.svcView.value.tone).toBeTruthy()
  })

  it('容器能力不可用：不调用 list，直接记下 reason', async () => {
    const { m } = setup({
      [CAP.CONTAINER_VIEW]: cap(true),
      [CAP.CONTAINER_MANAGE]: cap(false, 'daemon_unreachable'),
    })
    await m.loadStatus()
    expect(urls).not.toContain(API.containers.list())
    expect(m.ctUnavailable.value).toBe('daemon_unreachable')
  })

  it('容器菜单能力本身不支持：也不调用 list', async () => {
    const { m } = setup({})
    await m.loadStatus()
    expect(urls).not.toContain(API.containers.list())
    expect(m.containerSupported.value).toBe(false)
  })
})

describe('loadCerts：能力位不撒谎', () => {
  it('证书能力不支持：不请求，且保持未就绪', async () => {
    const { m } = setup({})
    await m.loadCerts()
    expect(urls).not.toContain(API.certs.list())
    expect(m.certsReady.value).toBe(false)
  })

  it('支持时成功写入并标记就绪；失败只把就绪位复位', async () => {
    const { m } = setup({ [CAP.SSL_ACME]: cap(true) })
    await m.loadCerts()
    expect(m.certs.value).toHaveLength(1)
    expect(m.certsReady.value).toBe(true)

    vi.mocked(api.get).mockRejectedValue(new Error('boom'))
    await m.loadCerts()
    expect(m.certsReady.value).toBe(false)
  })
})

describe('loadStatusAndTodos', () => {
  it('先刷磁贴再审证书（待办依赖两者）', async () => {
    const { m } = setup({ [CAP.SSL_SELFSIGNED]: cap(true) })
    await m.loadStatusAndTodos()
    expect(urls).toContain(API.services.list())
    expect(urls).toContain(API.certs.list())
  })
})
