/**
 * 设置页「面板维护」分区：检查更新 / 升级 / 重启面板 / 核准公网 IP
 * （从 SettingsView 抽离，2026-12-09）。
 *
 * ⚠ 等待逻辑**必须**走 `composables/serviceResume.ts`：
 *  - 重启面板：请求本身失败是预期（连接被切断），判据是 `/version` 能应答
 *    ⇒ `kind: 'any-response'`；
 *  - 升级：服务先退出再回来，必须等「版本号变了」才算成功
 *    ⇒ `kind: 'version-changed'`。若降级成 any-response，旧进程刚应答就会
 *    刷新页面，用户以为升级过了——单测挡不住这种「传错 rule」的改动，
 *    故由 `scripts/check-maintenance-wait.mjs` 在本文件钉住。
 * 不要在这里自写 setTimeout / Date.now 轮询（守卫会判红）。
 */
import { ref, computed, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import type { SettingsReport, UpgradeCheck } from '@/api/types'
import { useAuthStore } from '@/stores/auth'
import { toast, toastError } from '@/composables/useToast'
import { fetchAppVersion, waitForRecovery } from '@/composables/serviceResume'

export interface MaintenanceDeps {
  /** 页面持有的设置报告（安装与运行位置、升级基准版本都从这取） */
  report: Ref<SettingsReport | null>
}

export function useMaintenance(deps: MaintenanceDeps) {
  const auth = useAuthStore()

  const restartOpen = ref(false)
  const restarting = ref(false)
  // 检查更新：后端只读探测 GitHub Releases；网络失败由 data.error 带回，不抛 5xx
  const upgrade = ref<UpgradeCheck | null>(null)
  const checkingUpgrade = ref(false)
  const upgradeErr = ref('')
  const upgradeOpen = ref(false)
  const upgrading = ref(false)
  const canCheckUpdate = computed(() => auth.can('system.manage'))

  /** 安装与运行位置；旧后端缺该字段时按 null 处理，不伪造默认值。
   *  被维护操作消费：can_restart / can_upgrade / 升级确认框与 waitForUpgrade 的基准版本。 */
  const installation = computed(() => deps.report.value?.deployment.installation ?? null)

  // ── 公网出口 IP（核准） ──
  // 值来自 config.toml [info]（init 探测一次写入）；「核准 IP」重新探测并写回。
  // owner 专属（写 config.toml，与重启同档）；admin 看得到值但看不到按钮。
  const pubIp = ref<string | null>(null)
  const pubIpBusy = ref(false)
  const pubIpErr = ref('')
  const canApproveIp = computed(() => auth.can('system.manage') && auth.me?.role === 'owner')

  /** 只读展示：GET 失败静默显示「—」，不打红整页 */
  function loadPublicIp() {
    api.get<{ public_ip: string | null }>(API.system.publicIp())
      .then((r) => { pubIp.value = r.public_ip })
      .catch(() => {})
  }

  async function approvePublicIp() {
    if (pubIpBusy.value) return
    pubIpBusy.value = true
    pubIpErr.value = ''
    try {
      const r = await api.post<{ public_ip: string }>(API.system.publicIp(), {})
      pubIp.value = r.public_ip
      toast(`已核准公网 IP：${r.public_ip}`)
    } catch (e) {
      pubIpErr.value = errorText(e)
    } finally {
      pubIpBusy.value = false
    }
  }

  /**
   * 重启后面板会短暂断连：请求本身失败是**预期**，不能据此报错。
   * 真正的判据是 `/api/v1/version` 重新可用——恢复后刷新页面即可拿到新进程。
   * 40 秒上限：Type=simple 单元通常 1~3 秒起来；超过说明没起来，必须让用户去查。
   */
  async function waitForRestart() {
    await waitForRecovery({
      probe: fetchAppVersion,
      rule: { kind: 'any-response' },
      intervalMs: 1000,
      timeoutMs: 40_000,
      onTimeout: () => {
        restarting.value = false
        toast('面板 40 秒内未恢复：请用 SSH 执行 systemctl status panel 查看', 'err')
      },
    })
  }

  async function checkUpgrade() {
    if (checkingUpgrade.value) return
    checkingUpgrade.value = true
    upgradeErr.value = ''
    try {
      const r = await api.get<UpgradeCheck>(API.system.upgradeCheck())
      upgrade.value = r
      // 网络失败也是 200：不要把「检查失败」渲染成整块红色错误
      if (r.error) upgradeErr.value = r.error
    } catch (e) {
      upgradeErr.value = errorText(e)
    } finally {
      checkingUpgrade.value = false
    }
  }

  /** 升级期间服务会先退出再回来：等「见过断连」或「版本号变了」再刷新，避免旧进程
   *  刚一应答就 reload、页面看起来像没升级。3 分钟兜底。
   *  轮询骨架与判据在 `composables/serviceResume.ts`（顶栏同一份，别在这里改循环）。 */
  async function waitForUpgrade(from: string) {
    await waitForRecovery({
      probe: fetchAppVersion,
      rule: { kind: 'version-changed', from },
      intervalMs: 2000,
      timeoutMs: 180_000,
      onTimeout: () => {
        upgrading.value = false
        toast('升级 3 分钟内未完成：请 SSH 执行 journalctl -u panel-upgrade -n 50 查看', 'err')
      },
    })
  }

  async function doUpgrade() {
    upgradeOpen.value = false
    if (upgrading.value) return
    upgrading.value = true
    try {
      await api.post(API.system.upgrade(), { version: upgrade.value?.latest ?? null })
      toast('升级已交给后台执行，页面会在服务恢复后刷新')
      await waitForUpgrade(installation.value?.app_version ?? '')
    } catch (e) {
      upgrading.value = false
      toastError(e)
    }
  }

  async function doRestart() {
    restartOpen.value = false
    if (restarting.value) return
    restarting.value = true
    try {
      await api.post(API.system.restart(), {})
    } catch {
      // 重启瞬间连接被切断是预期行为；是否真的起来由 /version 轮询判定
    }
    toast('重启已发起，页面会在服务恢复后自动刷新')
    await waitForRestart()
  }

  return {
    restartOpen, restarting, upgrade, checkingUpgrade, upgradeErr, upgradeOpen, upgrading,
    canCheckUpdate, installation, pubIp, pubIpBusy, pubIpErr, canApproveIp,
    loadPublicIp, approvePublicIp, checkUpgrade, waitForRestart, waitForUpgrade, doUpgrade, doRestart,
  }
}
