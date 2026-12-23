// @vitest-environment jsdom
/**
 * 仪表盘「高负载救火捷径 hot」随 CPU/内存读数翻转的真挂载行为测试（P2-1）。
 *
 * 判据走 `poll()` 驱动后的 DOM（`.hot-tip` 渲染与否 + 文案），不读源码字符串：
 * ① 低负载（CPU 10 / 内存 50%）→ 不出现 .hot-tip；
 * ② 把 CPU 拉到 95（≥85 阈值）后 poll() → .hot-tip 出现且文案含「查看占用进程」。
 * 负向对照：若实现把阈值写错 / 没接 poll，两例判据会红。
 *
 * 用 `tier: 'nano'` 让 auth.pollingMode=true，onMounted 走 usePolling 而非
 * EventSource（jsdom 没实现 EventSource，SSE 分支会炸）。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { CAP } from '@/api/types'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import type { FakeRoute } from '@/test/apiFake'
import DashboardView from '@/views/DashboardView.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

function overview(cpuPct: number, memPct: number) {
  const total = 1048576 // 1 GiB
  return {
    ts: 1, uptime_sec: 3600,
    cpu_pct: cpuPct, cpu_cores: 4,
    mem_used_kib: Math.round(total * memPct / 100), mem_total_kib: total,
    load1: 1, disks: 1,
    disk_used_bytes: 50 * 1073741824, disk_total_bytes: 200 * 1073741824,
    net_in_bps: 0, net_out_bps: 0,
    tier: 'standard', degraded: false, public_ip: null,
  }
}

async function mountDashboard(cpuPct: number, memPct: number) {
  // 路由用函数式持有 overview，便于「改读数 → 再 poll() 重拉」翻转 hot。
  const ov = () => overview(cpuPct, memPct)
  // auth.loadMe() 会用 /system/capabilities 的 features 覆盖预设 caps，
  // 因此这里返回同一份矩阵：METRICS_READ supported=true（poll 才跑），
  // CONTAINER_MANAGE 打掉（避开容器状态块渲染，聚焦 hot）。
  const caps = capsAllOk({ [CAP.CONTAINER_MANAGE]: { supported: false, reason: 'daemon_unreachable' } })
  const routes: Record<string, FakeRoute> = {
    [API.auth.me()]: { user: 'admin', role: 'admin', permissions: ['system.view'], allowed_roots: ['/'], tier: 'nano' },
    [API.system.capabilities()]: { platform: {}, features: caps, limits: {} },
    [API.server.notes()]: [],
    [API.settings.dashboard()]: { cards: [] },
    [API.settings.readiness()]: { checks: {}, done: true },
    [API.preferences.self()]: { todo_ignores: [] },
    [API.system.overview()]: () => ov(),
    [API.metrics.realtime()]: { samples: [] },
    [API.services.list()]: { services: [] },
    [API.containers.list()]: [],
    [API.sites.list()]: [],
    [API.backups.list()]: [],
    [API.certs.list()]: [],
    [API.processes.list()]: [],
  }
  m = await mountView({
    component: DashboardView,
    tier: 'nano', // pollingMode=true：走 usePolling，规避 jsdom 无 EventSource
    perms: ['system.view', 'settings.manage', 'system.manage'],
    caps,
    routes,
  })
  await m.flush()
  return m
}

function hotTip(): HTMLElement | null {
  return document.querySelector('.hot-tip')
}

describe('仪表盘 · 高负载救火捷径（P2-1）', () => {
  it('低负载（CPU 10 / 内存 50%）不出现救火捷径', async () => {
    await mountDashboard(10, 50)
    expect(hotTip(), '低负载不该出现 .hot-tip').toBeNull()
  })

  it('CPU 拉到 95（≥85）后 poll() → 出现 .hot-tip 且给「查看占用进程」捷径', async () => {
    const mm = await mountDashboard(95, 50)
    const tip = hotTip()
    expect(tip, 'CPU 95% 应渲染救火捷径').toBeTruthy()
    expect(tip?.textContent).toContain('资源占用偏高')
    expect(tip?.textContent).toContain('查看占用进程')
  })
})
