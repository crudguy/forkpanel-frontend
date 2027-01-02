/**
 * 安全中心「SSH 登录 / 爆破记录」分区（从 SecurityView 抽离）。
 *
 * 两条边界：
 *  1. 日志来源是 journald，取不到时 `source='unavailable'`——这不是错误，
 *     页面要如实说「本机未提供登录日志」，而不是显示成空表；
 *  2. 从日志 IP 直接封禁走**能力位 + 权限双门控**，且前端先用 banIpIssue
 *     拦一次（后端仍会复核并严格校验 IP）：把注定失败的往返变成就地可读的原因。
 */
import { ref, computed } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { CAP } from '@/api/types'
import { toast } from '@/composables/useToast'
import { banIpIssue, type SshLoginEvent } from '@/composables/securityBaseline'

interface SshLogResult {
  rows: SshLoginEvent[]
  total: number
  source: 'journald' | 'unavailable'
  truncated: boolean
}

export function useSshLogins() {
  const auth = useAuthStore()

  const sshLogRows = ref<SshLoginEvent[]>([])
  const sshLogTotal = ref(0)
  const sshLogSource = ref<'journald' | 'unavailable'>('unavailable')
  const sshLogTruncated = ref(false)
  const sshLogErr = ref('')
  const sshLogLoading = ref(false)
  const sshLogQ = ref({ ip: '', user: '', result: '', risk: '' })

  async function loadSshLogins() {
    sshLogLoading.value = true
    sshLogErr.value = ''
    try {
      const r = await api.get<SshLogResult>(API.security.sshLogins(sshLogQ.value))
      sshLogRows.value = Array.isArray(r?.rows) ? r.rows : []
      sshLogTotal.value = r?.total ?? 0
      sshLogSource.value = r?.source ?? 'unavailable'
      sshLogTruncated.value = !!r?.truncated
    }
    // 日志分区独立失败：不牵连基线 / 会话 / 端口三块的展示
    catch (e) { sshLogErr.value = errorText(e); sshLogRows.value = [] }
    finally { sshLogLoading.value = false }
  }

  function resetSshLogFilter() {
    sshLogQ.value = { ip: '', user: '', result: '', risk: '' }
    loadSshLogins()
  }

  /** 双门控：有防火墙管理权限 + 本机 fail2ban 能力位为真 */
  const canBanIp = computed(() => auth.can('firewall.manage') && auth.supported(CAP.FAIL2BAN))
  const banBusy = ref('')
  const banErr = ref('')

  async function banFromLog(ip: string) {
    if (!canBanIp.value) return
    const target = ip.trim()
    const issue = banIpIssue(target)
    if (issue) {
      banErr.value = `无法封禁 ${target}：${issue}`
      toast(banErr.value, 'warn')
      return
    }
    banErr.value = ''
    banBusy.value = target
    try {
      const r = await api.post<{ jail: string; ip: string; already_banned: boolean }>(
        API.firewall.fail2banBan(), { ip: target })
      toast(r?.already_banned
        ? `${target} 已在封禁列表，未重复下发`
        : `已封禁 ${target}（jail: ${r?.jail ?? '—'}）`,
        r?.already_banned ? 'info' : 'ok')
    } catch (e) {
      banErr.value = `封禁 ${target} 失败：${errorText(e)}`
      toast(banErr.value, 'err')
    } finally {
      banBusy.value = ''
    }
  }

  return {
    sshLogRows, sshLogTotal, sshLogSource, sshLogTruncated, sshLogErr, sshLogLoading, sshLogQ,
    loadSshLogins, resetSshLogFilter, canBanIp, banBusy, banErr, banFromLog,
  }
}
