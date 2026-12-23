// @vitest-environment jsdom
/**
 * 仪表盘【部署就绪】勾选 / 取消勾选的就地反馈行为测试（2026-12-23 裁决）。
 *
 * 判据走真挂载后的 DOM + `fake.lastBody`，不读源码字符串：
 * ① 勾选 → PUT 出翻转后的 checks；`.readiness-count` 就地 1/6 → 2/6；**不弹任何 toast**；
 * ② 取消勾选 → PUT 出 false；`.readiness-count` 2/6 → 1/6；**不弹任何 toast**；
 * ③ PUT 失败 → 仍可见错误提示（失败不静默），`.readiness-count` 保持旧值。
 * 负向对照：恢复 `toast(next[id] ? '已记录' : '已取消标记')` 后 ①② 转红。
 *
 * 用 `tier: 'nano'` 让 auth.pollingMode=true，onMounted 走 usePolling 而非
 * EventSource（jsdom 没实现 EventSource，SSE 分支会炸）。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { CAP, type ReadinessCheckId, type ReadinessPayload } from '@/api/types'
import { readinessSummary } from '@/composables/readiness'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import { fakeError, type FakeRoute } from '@/test/apiFake'
import { clearToasts, toastTexts, withToastHost } from '@/test/toastHarness'
import DashboardView from '@/views/DashboardView.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

const INITIAL: Record<ReadinessCheckId, boolean> = {
  owner_created: true,
  reverse_proxy: false,
  tls: false,
  mfa: false,
  restore_drill: false,
  alert_watch: false,
}

function payload(checks: Record<ReadinessCheckId, boolean>): ReadinessPayload {
  return { ...readinessSummary(checks), checks }
}

function overview() {
  const total = 1048576 // 1 GiB
  return {
    ts: 1, uptime_sec: 3600,
    cpu_pct: 10, cpu_cores: 4,
    mem_used_kib: Math.round(total * 0.5), mem_total_kib: total,
    load1: 1, disks: 1,
    disk_used_bytes: 50 * 1073741824, disk_total_bytes: 200 * 1073741824,
    net_in_bps: 0, net_out_bps: 0,
    tier: 'standard', degraded: false, public_ip: null,
  }
}

async function mountDashboard(
  putResult?: FakeRoute,
  initialChecks: Record<ReadinessCheckId, boolean> = INITIAL,
) {
  clearToasts()
  let checks = { ...initialChecks }
  const caps = capsAllOk({ [CAP.CONTAINER_MANAGE]: { supported: false, reason: 'daemon_unreachable' } })
  const readinessRoute: FakeRoute = (ctx) => {
    if (ctx.method === 'PUT') {
      if (putResult !== undefined) return putResult
      checks = (ctx.body as { checks: Record<ReadinessCheckId, boolean> }).checks
    }
    return payload(checks)
  }
  const routes: Record<string, FakeRoute> = {
    [API.auth.me()]: { user: 'admin', role: 'admin', permissions: ['system.view', 'settings.manage', 'system.manage'], allowed_roots: ['/'], tier: 'nano' },
    [API.system.capabilities()]: { platform: {}, features: caps, limits: {} },
    [API.server.notes()]: [],
    [API.settings.dashboard()]: { cards: [] },
    [API.settings.readiness()]: readinessRoute,
    [API.preferences.self()]: { todo_ignores: [] },
    [API.system.overview()]: overview(),
    [API.metrics.realtime()]: { samples: [] },
    [API.services.list()]: { services: [] },
    [API.containers.list()]: [],
    [API.sites.list()]: [],
    [API.backups.list()]: [],
    [API.certs.list()]: [],
    [API.processes.list()]: [],
  }
  m = await mountView({
    component: withToastHost(DashboardView),
    tier: 'nano', // pollingMode=true：走 usePolling，规避 jsdom 无 EventSource
    perms: ['system.view', 'settings.manage', 'system.manage'],
    caps,
    routes,
  })
  await m.flush()
  return m
}

function readinessCheck(label: string): HTMLInputElement {
  const li = [...document.querySelectorAll<HTMLElement>('.readiness-item')]
    .find((x) => x.querySelector('.readiness-label')?.textContent?.includes(label))
  if (!li) throw new Error(`找不到就绪项：${label}`)
  const cb = li.querySelector<HTMLInputElement>('input[type="checkbox"]')
  if (!cb) throw new Error(`找不到就绪项复选框：${label}`)
  return cb
}

function toggleCheck(cb: HTMLInputElement, checked: boolean): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set
  if (!setter) throw new Error('HTMLInputElement.prototype.checked 没有 setter（环境异常）')
  setter.call(cb, checked)
  cb.dispatchEvent(new Event('input', { bubbles: true }))
  cb.dispatchEvent(new Event('change', { bubbles: true }))
}

function readinessCount(host: HTMLElement): string {
  return (host.querySelector('.readiness-count')?.textContent ?? '').trim()
}

describe('仪表盘 · 部署就绪勾选就地反馈（不弹冗余 toast）', () => {
  it('勾选 → PUT 翻转后的 checks，readiness-count 从 1/6 变 2/6，无 toast', async () => {
    const mm = await mountDashboard()
    expect(readinessCount(mm.host)).toBe('1/6')
    expect(readinessCheck('owner 已启用 MFA').checked).toBe(false)

    toggleCheck(readinessCheck('owner 已启用 MFA'), true)
    await mm.flush()

    expect(mm.fake.count(API.settings.readiness(), 'PUT')).toBe(1)
    expect(mm.fake.lastBody(API.settings.readiness(), 'PUT')).toEqual({ checks: { ...INITIAL, mfa: true } })
    expect(readinessCount(mm.host), '勾选结果应就地由 readiness-count 表达').toBe('2/6')
    expect(toastTexts(), '成功勾选不该再弹「已记录」这类冗余 toast').toEqual([])
  })

  it('取消勾选 → PUT 出 false，readiness-count 从 2/6 回 1/6，无 toast', async () => {
    const mm = await mountDashboard(undefined, { ...INITIAL, mfa: true })
    expect(readinessCount(mm.host)).toBe('2/6')
    expect(readinessCheck('owner 已启用 MFA').checked).toBe(true)

    toggleCheck(readinessCheck('owner 已启用 MFA'), false)
    await mm.flush()

    expect(mm.fake.count(API.settings.readiness(), 'PUT')).toBe(1)
    expect(mm.fake.lastBody(API.settings.readiness(), 'PUT')).toEqual({ checks: INITIAL })
    expect(readinessCount(mm.host), '取消勾选应就地由 readiness-count 表达').toBe('1/6')
    expect(toastTexts(), '成功取消不该再弹「已取消标记」这类冗余 toast').toEqual([])
  })

  it('PUT 失败 → 仍可见错误提示（失败不静默），readiness-count 不变', async () => {
    const mm = await mountDashboard(fakeError(400, 10001, 'invalid input', { reason: '标记保存失败' }))
    expect(readinessCount(mm.host)).toBe('1/6')

    toggleCheck(readinessCheck('owner 已启用 MFA'), true)
    await mm.flush()

    expect(mm.fake.count(API.settings.readiness(), 'PUT')).toBe(1)
    expect(readinessCount(mm.host), '失败时不应就地伪造勾选结果').toBe('1/6')
    expect(toastTexts()).toContain('标记保存失败')
  })
})

function readinessToggle(host: HTMLElement): HTMLButtonElement {
  const b = host.querySelector<HTMLButtonElement>('.readiness-toggle')
  if (!b) throw new Error('找不到「部署就绪」展开/收起按钮')
  return b
}

function readinessList(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>('.readiness-list')
}

const ALL_DONE: Record<ReadinessCheckId, boolean> = {
  owner_created: true,
  reverse_proxy: true,
  tls: true,
  mfa: true,
  restore_drill: true,
  alert_watch: true,
}

describe('仪表盘 · 部署就绪展开/收起（受单一 readinessOpen 控制）', () => {
  it('未就绪默认展开，点「收起」真收起、再点「展开」真展开；无「去完成」文案', async () => {
    const mm = await mountDashboard()
    expect(readinessCount(mm.host)).toBe('1/6')
    expect(readinessList(mm.host), '未就绪应先摊开待办清单').toBeTruthy()
    expect(readinessToggle(mm.host).textContent?.trim()).toBe('收起')
    expect(readinessToggle(mm.host).getAttribute('aria-expanded')).toBe('true')
    expect(readinessToggle(mm.host).textContent).not.toContain('去完成')

    readinessToggle(mm.host).click()
    await mm.flush()
    expect(readinessList(mm.host), '点收起后清单必须消失').toBeNull()
    expect(readinessToggle(mm.host).textContent?.trim()).toBe('展开')
    expect(readinessToggle(mm.host).getAttribute('aria-expanded')).toBe('false')

    readinessToggle(mm.host).click()
    await mm.flush()
    expect(readinessList(mm.host), '再点展开后清单必须回来').toBeTruthy()
    expect(readinessToggle(mm.host).textContent?.trim()).toBe('收起')
    expect(readinessToggle(mm.host).getAttribute('aria-expanded')).toBe('true')
  })

  it('已就绪默认收起，点「展开」可查看清单、点「收起」再收起', async () => {
    const mm = await mountDashboard(undefined, ALL_DONE)
    expect(readinessCount(mm.host)).toBe('6/6')
    expect(readinessList(mm.host), '已就绪应默认收起').toBeNull()
    expect(readinessToggle(mm.host).textContent?.trim()).toBe('展开')

    readinessToggle(mm.host).click()
    await mm.flush()
    expect(readinessList(mm.host)?.querySelectorAll('.readiness-item').length).toBe(6)
    expect(readinessToggle(mm.host).textContent?.trim()).toBe('收起')

    readinessToggle(mm.host).click()
    await mm.flush()
    expect(readinessList(mm.host)).toBeNull()
  })

  it('勾选跨过「已就绪」阈值后，展开态不被自动改写（只受用户操作控制）', async () => {
    const mm = await mountDashboard(undefined, { ...ALL_DONE, alert_watch: false })
    expect(readinessCount(mm.host)).toBe('5/6')
    expect(readinessList(mm.host)).toBeTruthy()
    expect(readinessToggle(mm.host).textContent?.trim()).toBe('收起')

    toggleCheck(readinessCheck('告警通道已配置并确认有人盯守'), true)
    await mm.flush()
    expect(readinessCount(mm.host)).toBe('6/6')
    expect(readinessList(mm.host), '变已就绪不该自动把清单收起').toBeTruthy()
    expect(readinessToggle(mm.host).textContent?.trim()).toBe('收起')

    readinessToggle(mm.host).click()
    await mm.flush()
    expect(readinessList(mm.host)).toBeNull()
  })
})
