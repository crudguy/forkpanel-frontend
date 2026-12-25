/**
 * 概览「运行状态」磁贴 + 待办数据源（从 DashboardView 抽离）。
 *
 * 四路列表**各自独立抓取**：单点失败只让对应磁贴进入错误态，不拖累整块渲染
 * （P1-20：此前失败被静默吞成「—」，与「健康但为空」无法区分）。
 * 容器不可用时不调用 list，直接读能力矩阵的 reason——否则会撞 501 把控制台刷红。
 * 证书列表单独一轮，能力不支持时根本不请求（能力位不撒谎）。
 */
import { computed, ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { CAP, type Cert } from '@/api/types'
import { useAuthStore } from '@/stores/auth'
import { bkTile, ctTile, siteTile, svcTile } from '@/composables/dashboardStatus'

/** 待办推导所需的备份计划子集（只取判定字段，不把整条含凭据标志的 DTO 透进视图）。 */
export interface BackupPlanInfo {
  id: number
  kind: string
  last_result: string | null
  last_run_at: number | null
  enabled: boolean
}

export function useDashboardStatus() {
  const auth = useAuthStore()

  const svc = ref<{ total: number; active: number; failed: number; ok: boolean }>({ total: 0, active: 0, failed: 0, ok: false })
  const ct = ref<{ total: number; running: number; ok: boolean }>({ total: 0, running: 0, ok: false })
  // 容器不可用的原因（取自能力矩阵，避免为诊断而调用 list 触发 501）：daemon_unreachable | binary_missing
  const ctUnavailable = ref<string>('')
  const site = ref<{ total: number; enabled: number; ok: boolean }>({ total: 0, enabled: 0, ok: false })
  /** 站点 WAF 明细（喂「需要关注」区），与 site 磁贴统计同源一次抓取。 */
  const wafSites = ref<{ deployed: boolean; waf_enabled: boolean }[]>([])
  const bk = ref<{ total: number; fail: number; ok: boolean; plans: BackupPlanInfo[] }>(
    { total: 0, fail: 0, ok: false, plans: [] })
  // 证书列表供「需要关注」区判定临近到期；单独一轮 30s（与状态磁贴同频），
  // 抓取失败只影响待办区（不产生条目），不拖累指标卡与磁贴（P1-20 同纪律）。
  const certs = ref<Cert[]>([])
  const certsReady = ref(false)

  const containerSupported = computed(() => auth.supported(CAP.CONTAINER_VIEW))

  // ── P1-20：抓取失败不再静默渲染成「—」 ──
  // 原先四路失败全是裸 catch 静默吞掉，ok 停留 false，磁贴显示「—」+ 灰点，与
  // 「健康但真的是空」在用户侧无法区分。现在失败写入错误文案，磁贴显示
  // 「加载失败」+ 琥珀点，区块级错误条给出原因与重试（与 ovError 同范式）。
  // 推导逻辑住在 composables/dashboardStatus.ts（.vue 纯逻辑没法单测）。
  const svcErr = ref('')
  const ctErr = ref('')
  const siteErr = ref('')
  const bkErr = ref('')
  const statusErr = computed(() => svcErr.value || ctErr.value || siteErr.value || bkErr.value)
  const svcView = computed(() => svcTile(svc.value, svcErr.value))
  const ctView = computed(() => ctTile(ct.value, ctErr.value, ctUnavailable.value))
  const siteView = computed(() => siteTile(site.value, siteErr.value))
  const bkView = computed(() => bkTile(bk.value, bkErr.value))

  /** 服务磁贴跳转目标：**必须直达「服务」Tab**。
   *  ⚠ 不能跳 `/services` —— 它会重定向到默认的「软件」Tab，进去满屏是软件包，
   *  看不到 systemd 服务列表（概览报「N 个服务异常」、点进去却像"没有异常"，就是这么来的）。
   *  有异常时附带 `?filter=failed`，服务页只列失败项，省去在长列表里翻找。 */
  const svcTo = computed(() =>
    !svcErr.value && svc.value.failed > 0 ? '/services/units?filter=failed' : '/services/units')

  async function loadStatus() {
    // 各列表独立抓取，单点失败只让对应磁贴进入错误态（P1-20），不拖累整块渲染
    // 并发拉取，避免 5 个请求串行叠加延迟
    await Promise.all([
      (async () => { try {
      // 注意：服务列表是包装对象（{init_system, services}），不是裸数组
      const r = await api.get<{ services: { state: string }[] }>(API.services.list())
      const list = r.services ?? []
      svc.value = { total: list.length, active: list.filter(s => s.state === 'active').length,
        failed: list.filter(s => s.state === 'failed').length, ok: true }
      svcErr.value = ''
    } catch (e) { svcErr.value = errorText(e) }
      })(),
      (async () => {
    if (containerSupported.value) {
      // 能力双轨：container.view 只控制菜单/卡片可见（containerSupported 已判定），
      // 真正能否操作取决于 container.manage（守护进程可达性）。
      // 不可用时直接读能力矩阵的 reason，避免调用 list 撞 CONTAINER_MANAGE 门禁而返回 501、污染控制台。
      const cm = auth.capabilities[CAP.CONTAINER_MANAGE]
      if (cm?.supported) {
        try {
          const list = await api.get<{ state: string }[]>(API.containers.list())
          ct.value = { total: list.length, running: list.filter(c => c.state === 'running').length, ok: true }
          ctErr.value = ''
        } catch (e) { ctErr.value = errorText(e) }
      } else {
        ctUnavailable.value = cm?.reason || 'unknown'
      }
    }
      })(),
      (async () => { try {
      const list = await api.get<{ enabled: boolean; deployed: boolean; waf_enabled: boolean }[]>(API.sites.list())
      site.value = { total: list.length, enabled: list.filter(s => s.enabled).length, ok: true }
      wafSites.value = list.map(s => ({ deployed: s.deployed, waf_enabled: s.waf_enabled }))
      siteErr.value = ''
    } catch (e) { siteErr.value = errorText(e) }
      })(),
      (async () => { try {
      const list = await api.get<BackupPlanInfo[]>(API.backups.list())
      bk.value = { total: list.length, fail: list.filter(p => p.last_result === 'fail').length, ok: true,
        plans: list }
      bkErr.value = ''
    } catch (e) { bkErr.value = errorText(e) }
      })(),
    ])
  }

  /** 证书列表单独加载：只喂「需要关注」区，能力/权限不支持时不请求（能力位不撒谎）。 */
  async function loadCerts() {
    if (!auth.supported(CAP.SSL_ACME) && !auth.supported(CAP.SSL_SELFSIGNED)) return
    try {
      certs.value = await api.get<Cert[]>(API.certs.list()) ?? []
      certsReady.value = true
    } catch { certsReady.value = false }
  }

  /** 30s 一轮：运行状态磁贴 + 待办数据源（证书）同频刷新。 */
  async function loadStatusAndTodos() {
    await loadStatus()
    await loadCerts()
  }

  return {
    svc, ct, ctUnavailable, site, wafSites, bk, certs, certsReady,
    containerSupported, svcErr, ctErr, siteErr, bkErr, statusErr,
    svcView, ctView, siteView, bkView, svcTo,
    loadStatus, loadCerts, loadStatusAndTodos,
  }
}
