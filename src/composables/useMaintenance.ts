/**
 * 设置页「面板维护」分区：只保留本页独有的公网 IP 核准。
 *
 * 检查更新 / 执行升级 / 重启面板已在右上角版本号入口统一管理
 * （`TopbarMaintenance.vue` 的版本面板与重启下拉），不要再在本页复制一份——
 * 两处入口的判据、门控与提示曾各自维护，改动一处漏一处就会出现「这里点了没反应」。
 *
 * 公网 IP 是展示性事实（config.toml `[info]`）：只读展示，「核准 IP」重新探测并写回，
 * owner 专属（写的是面板自身部署文件）。GET 失败静默显示「—」，不打红整页。
 */
import { ref, computed } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { toast } from '@/composables/useToast'

export function useMaintenance() {
  const auth = useAuthStore()

  const pubIp = ref<string | null>(null)
  const pubIpBusy = ref(false)
  const pubIpErr = ref('')
  const canApproveIp = computed(() => auth.can('system.manage') && auth.me?.role === 'owner')

  function loadPublicIp() {
    api.get<{ public_ip: string | null }>(API.system.publicIp())
      .then((r) => { pubIp.value = r.public_ip })
      .catch(() => { /* GET 失败只显示「—」，不打红整页 */ })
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

  return { pubIp, pubIpBusy, pubIpErr, canApproveIp, loadPublicIp, approvePublicIp }
}
