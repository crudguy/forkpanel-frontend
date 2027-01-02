import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { api } from '@/api/client'
import { syncTimePrefFromServer } from '@/composables/useTimePref'
import { setDisplayPrefsEnabled, syncDisplayPrefsFromServer } from '@/composables/useDisplayPrefs'
import { API } from '@/api/endpoints'
import { CAP, unsupportedReason, type CapabilityMap, type Limits, type PlatformInfo } from '@/api/types'

export interface Me {
  user: string
  role: string
  permissions: string[]
  allowed_roots: string[]
  /** MFA 是否已启用（/auth/me 权威下发；旧后端无此字段 → undefined 按未启用） */
  mfa_enabled?: boolean
}

/**
 * 认证 + 能力矩阵。
 *
 * 关键设计：菜单可见性 = 能力位 AND 权限点。
 * 二者缺一都置灰，这样"平台不支持"和"你没权限"在 UI 上是同一套机制。
 */
export const useAuthStore = defineStore('auth', () => {
  const me = ref<Me | null>(null)
  const capabilities = ref<CapabilityMap>({})
  /** 高危并发上限（P2-5）。后端未下发时回落 4——那是当前唯一实现值，见 docs/env.md。 */
  const limits = ref<Limits | null>(null)
  const platform = ref<PlatformInfo | null>(null)
  const loading = ref(false)

  const loggedIn = computed(() => me.value !== null)

  /** 平台能力是否支持（与权限无关，纯平台维度） */
  const supported = (key: string) => capabilities.value[key]?.supported ?? false

  /** 能力的后端实现名（`webserver.manage` → `nginx` / `caddy`；未接入或无后端为 null）。
   *  ⚠ 同一能力位在不同后端下**覆盖面并不相同**（如 caddy 无 rate_limit、不开放加密套件），
   *  前端据此决定哪些字段真能生效——否则就是「能填但不生效」的假控件。 */
  const backend = (key: string) => capabilities.value[key]?.backend ?? null

  /** 是否有某个 RBAC 权限点 */
  const can = (perm: string) => me.value?.permissions.includes(perm) ?? false

  /** 菜单/操作是否可用：能力位 AND 权限点 */
  const enabled = (capKey: string, perm: string) => supported(capKey) && can(perm)

  /**
   * 置灰原因：先说平台不支持（**透出后端给的具体原因**），再说权限不足。
   *
   * ⚠️ 具体原因不能省。`当前环境不支持此功能` 这类笼统话在排障上等于没说：
   *   用户看到「公网访问」灰着，却不知道是缺 nginx、缺脚本还是没跑在 root，
   *   既不会去装也无从求助，观感上等同于"这功能没做"。后端已在
   *   `unsupported_reason` 里带了可执行归因（`need_nginx` / `script_missing` /
   *   `non_root`），这里原样透出即可——不新造文案，避免与后端口径漂移。
   */
  const whyDisabled = (capKey: string, perm: string): string | null => {
    if (!supported(capKey)) {
      const why = unsupportedReason(capabilities.value, capKey)
      return why ? `当前环境不支持：${why}` : '当前环境不支持此功能'
    }
    if (!can(perm)) return '权限不足'
    return null
  }

  /** 在途的 loadMe：并发调用（路由守卫 + 首屏视图）共享同一个 Promise。 */
  let meInFlight: Promise<void> | null = null

  /**
   * 拉会话与偏好。
   *
   * ⚠ 一次 `loadMe` 是 4 个请求（auth/me + capabilities + preferences×2），而
   * 路由守卫与首页挂载都会调它——不短路就会在默认落地页白打两遍。
   * 两条去重：① 已登录且非 forced 直接返回（缓存命中）；
   * ② 并发时返回同一个在途 Promise，而不是再发一轮。
   */
  async function loadMe(force = false): Promise<void> {
    if (!force && me.value) return
    if (meInFlight) return meInFlight
    meInFlight = fetchMeAndPrefs()
    try {
      await meInFlight
    } finally {
      meInFlight = null
    }
  }

  async function fetchMeAndPrefs() {
    loading.value = true
    try {
      const r = await api.get<Me & { capabilities: CapabilityMap }>(API.auth.me())
      me.value = { user: r.user, role: r.role, permissions: r.permissions,
                   allowed_roots: r.allowed_roots,
                   mfa_enabled: r.mfa_enabled }
      capabilities.value = r.capabilities ?? {}

      // platform/limits 来自 /system/capabilities；两类偏好来自 /preferences。
      // 三者互不依赖，登录后并行拉取以减少首屏等待。各自失败都不阻塞登录。
      //
      // ⚠ display prefs：必须先开出口再同步——同步时服务端 null 的字段会回填本机值
      // （回填要能 PATCH）。若同步失败，要关闭出口，避免把上一个人的本机 map 冲到服务端。
      setDisplayPrefsEnabled(true)
      const [, timeRes, dispRes] = await Promise.allSettled([
        refreshCapabilities(),
        syncTimePrefFromServer(),
        syncDisplayPrefsFromServer(),
      ])

      // capabilities 失败由 refreshCapabilities 内部留痕并静默（能力矩阵已由 /auth/me
      // 填好，只丢 platform/limits，UI 降级为 —），所以这里只处理另外两路。
      if (timeRes.status === 'rejected') {
        console.warn('[panel] 用户偏好加载失败，沿用本机设置：', timeRes.reason)
      }
      if (dispRes.status === 'rejected') {
        // 没拉到服务端快照就关掉 PATCH 出口：此时本机 map 可能是上一个人的，
        // 继续写会把服务端已有字段整列冲掉（后端按字段替换，不做 map 深合并）。
        setDisplayPrefsEnabled(false)
        console.warn('[panel] 显示偏好加载失败，沿用本机设置：', dispRes.reason)
      }
    } finally {
      loading.value = false
    }
  }

  /**
   * 只刷新能力矩阵（不重取会话 / 偏好）。
   *
   * 用途：面板运行期能力位会变——典型是用户在「软件」页装了 nginx/caddy，
   * 后端 `/system/capabilities` 会按现场探测把 `webserver.manage` 改为可用。
   * 装完软件后调用一次，网站页立刻可建站，不需要重启 / 重装面板。
   * 失败静默：下一次 loadMe 会再取，不该因为一次刷新失败打断安装成功提示。
   */
  async function refreshCapabilities() {
    try {
      const r = await api.get<{ platform: PlatformInfo; features: CapabilityMap; limits?: Limits }>(
        API.system.capabilities())
      platform.value = r.platform
      capabilities.value = r.features
      limits.value = r.limits ?? null
    } catch (e) {
      console.warn('[panel] /system/capabilities 刷新失败，沿用现有能力矩阵：', e)
    }
  }

  async function login(username: string, password: string, totp?: string) {
    // skipAuthRedirect：凭据错误返回 401，但**不是**"会话过期"——不能触发全局
    // `panel:unauthorized`（它会清会话并 push 登录路由，而人就站在登录页上）。
    // 同页首启向导已这么做，登录请求此前遗漏。
    await api.post(API.auth.login(), { username, password, totp }, { skipAuthRedirect: true })
    // forced：登录页可能是在旧会话（me 仍有值）上换账号，不能命中缓存。
    await loadMe(true)
  }

  async function logout() {
    // 必须等后端确认登出成功再清前端状态：请求失败时服务端会话仍然有效，
    // 若先清状态并跳登录页，刷新后又直接进面板——用户以为退了，其实没退。
    // 失败向上抛，由调用方给可见反馈（MainLayout 的 toast）。
    await api.post(API.auth.logout())
    clearSession()
  }

  /** 仅清前端会话状态（不请求后端）：会话已失效（如收到 401）时用，避免对已失效会话再发请求 */
  function clearSession() {
    me.value = null
    capabilities.value = {}
    limits.value = null
    platform.value = null
    // 关掉 PATCH 出口：登录页切主题等未登录操作只写本机，不产生无谓的 401。
    setDisplayPrefsEnabled(false)
  }

  const metricsAvailable = computed(() => supported(CAP.METRICS_READ))
  /** 当前 Web 服务器后端（nginx / caddy；未接入为 null）——站点表单按它收窄可填项 */
  const webBackend = computed(() => backend(CAP.WEBSERVER_MANAGE))
  /** Web 终端并发上限。**不要**在视图里再写死一个 4——后端改上限时前端必须跟着变。 */
  const terminalMax = computed(() => limits.value?.terminal_max_sessions ?? 4)

  return {
    me, capabilities, platform, limits, terminalMax, loading, loggedIn, metricsAvailable, webBackend,
    supported, backend, can, enabled, whyDisabled, loadMe, refreshCapabilities, login, logout, clearSession,
  }
})
