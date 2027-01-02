<script setup lang="ts">
/**
 * SSH 登录记录表：安全中心「SSH 登录记录」与日志中心「SSH 登录」Tab 共用。
 *
 * 状态、筛选与封禁逻辑两处都复用 `useSshLogins`；这里只收编**渲染**
 * （表 + 空态 + 骨架）一份，避免两份模板/列宽各自漂移（对齐 WafEventTable 先例）。
 * 列宽取值以安全中心为准（风险标签较长：疑似爆破 / root 登录成功 / 扫描探测）。
 */
import { fmtDateTime } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import Icon from '@/components/Icon.vue'
import {
  BAN_IP_HINT, sshLogTime, sshResultLabel, sshRiskBadge, sshRiskLabel, type SshLoginEvent,
} from '@/composables/securityBaseline'

const props = defineProps<{
  rows: SshLoginEvent[]
  loading: boolean
  canBanIp: boolean
  banBusy: string
  /** 日志源（'journald' | 'unavailable' 等）：决定空态提示文案 */
  source: string
}>()
const emit = defineEmits<{ ban: [ip: string] }>()
</script>

<template>
  <div v-if="props.rows.length" class="t-scroll">
    <table class="fixed" aria-label="SSH 登录记录" v-table-nav>
      <colgroup>
        <col class="w-ltime" /><col class="w-lip" /><col class="w-luser" />
        <col class="w-lres" /><col class="w-lrisk" /><col class="w-ldetail" /><col class="w-lact" />
      </colgroup>
      <thead><tr>
        <th scope="col">时间</th><th scope="col">来源 IP</th><th scope="col">用户</th>
        <th scope="col">结果</th><th scope="col">风险类型</th><th scope="col">详情</th><th scope="col">操作</th>
      </tr></thead>
      <tbody>
        <tr v-for="(e, i) in props.rows" :key="`${e.ts_unix}-${e.ip}-${i}`">
          <td class="muted nowrap">{{ sshLogTime(e.ts_unix, fmtDateTime) }}</td>
          <td class="mono">{{ e.ip }}</td>
          <td>{{ e.user }}</td>
          <td>
            <span class="badge" :class="e.result === 'success' ? 'badge-ok' : 'badge-danger'">
              {{ sshResultLabel(e.result) }}
            </span>
          </td>
          <td><span class="badge" :class="sshRiskBadge(e.risk)">{{ sshRiskLabel(e.risk) }}</span></td>
          <td class="muted" :title="e.detail">{{ e.detail.length > 80 ? `${e.detail.slice(0, 80)}…` : e.detail }}</td>
          <td class="col-actions">
            <button v-if="props.canBanIp" class="btn-ghost btn-sm" type="button"
              :title="BAN_IP_HINT" :disabled="props.banBusy === e.ip" aria-label="封禁该 IP"
              @click="emit('ban', e.ip)">
              <Icon name="shield" :size="13" /><span class="tool-label">{{ props.banBusy === e.ip ? '封禁中…' : '封禁' }}</span>
            </button>
            <span v-else class="muted tiny" :title="BAN_IP_HINT">不可管理</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
  <EmptyState v-else-if="!props.loading" title="暂无 SSH 登录记录"
    :hint="props.source === 'unavailable'
      ? '日志源不可用：可能是认证日志不存在，或当前账号无读取权限。'
      : '登录成功与失败的尝试都会记录在这里；从未有登录尝试时为空。'" />
  <div v-else class="skeleton box" />
</template>

<style scoped>
col.w-ltime { width: 150px; }
col.w-lip { width: 130px; }
col.w-luser { width: 110px; }
col.w-lres { width: 84px; }
col.w-lrisk { width: 132px; }
col.w-ldetail { width: auto; }
col.w-lact { width: 92px; }
</style>
