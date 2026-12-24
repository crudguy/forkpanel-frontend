<script setup lang="ts">
/**
 * 日志中心「SSH 登录」Tab：sshd 的登录成功 / 失败 / 疑似爆破记录。
 *
 * 状态、筛选与就地封禁完全复用 `useSshLogins`（安全中心同一实现）：
 * 本页只把这份日志放进统一入口，不改安全中心的任何行为；
 * 封禁仍是「防火墙权限 + fail2ban 能力位」双门控，不可用时如实显示「不可管理」。
 */
import { onMounted } from 'vue'
import { fmtDateTime } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import Icon from '@/components/Icon.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import { useSshLogins } from '@/composables/useSshLogins'
import {
  sshResultLabel, sshRiskLabel, sshRiskBadge, sshLogTime, BAN_IP_HINT,
} from '@/composables/securityBaseline'

const {
  sshLogRows, sshLogTotal, sshLogSource, sshLogTruncated, sshLogErr, sshLogLoading, sshLogQ,
  loadSshLogins, resetSshLogFilter, canBanIp, banBusy, banErr, banFromLog,
} = useSshLogins()

onMounted(() => { void loadSshLogins() })
</script>

<template>
  <div class="view list-fill">
    <div class="card flush toolbar-card list-card">
      <div class="card-toolbar">
        <Icon name="terminal" :size="15" class="sec-ico" />
        <span class="sec-title">SSH 登录记录</span>
        <span class="count">共 {{ sshLogTotal }} 条</span>
        <span class="spacer" />
        <span class="muted small">来源 {{ sshLogSource === 'journald' ? 'journald' : '不可用' }}</span>
        <RefreshBtn :disabled="sshLogLoading" sm @click="loadSshLogins" />
      </div>

      <div class="log-filter">
        <input v-model="sshLogQ.ip" class="filter log-inp" placeholder="来源 IP" aria-label="来源 IP" @keyup.enter="loadSshLogins" />
        <input v-model="sshLogQ.user" class="filter log-inp" placeholder="用户名" aria-label="用户名" @keyup.enter="loadSshLogins" />
        <select v-model="sshLogQ.result" class="filter log-sel" aria-label="按结果筛选" @change="loadSshLogins">
          <option value="">全部结果</option><option value="success">成功</option><option value="failed">失败</option>
        </select>
        <select v-model="sshLogQ.risk" class="filter log-sel" aria-label="按风险筛选" @change="loadSshLogins">
          <option value="">全部风险</option>
          <option value="brute_force">疑似爆破</option>
          <option value="root_login">root 登录成功</option>
          <option value="root_attempt">尝试 root 登录</option>
          <option value="invalid_user">无效用户</option>
          <option value="failed_password">密码错误</option>
          <option value="none">无</option>
        </select>
        <button class="btn-ghost btn-sm" :disabled="sshLogLoading" @click="loadSshLogins">查询</button>
        <button class="btn-ghost btn-sm" :disabled="sshLogLoading" @click="resetSshLogFilter">重置</button>
      </div>

      <p v-if="sshLogErr" class="err-bar form-msg" role="alert">
        <Icon name="alert" :size="15" class="ic" /><span>{{ sshLogErr }}</span>
      </p>
      <p v-if="banErr" class="err-bar form-msg" role="alert">
        <Icon name="alert" :size="15" class="ic" /><span>{{ banErr }}</span>
      </p>

      <div v-if="sshLogRows.length" class="t-scroll">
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
            <tr v-for="(e, i) in sshLogRows" :key="`${e.ts_unix}-${e.ip}-${i}`">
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
                <button v-if="canBanIp" class="btn-ghost btn-sm" type="button"
                  :title="BAN_IP_HINT" :disabled="banBusy === e.ip" aria-label="封禁该 IP"
                  @click="banFromLog(e.ip)">
                  <Icon name="shield" :size="13" /><span class="tool-label">{{ banBusy === e.ip ? '封禁中…' : '封禁' }}</span>
                </button>
                <span v-else class="muted tiny" :title="BAN_IP_HINT">不可管理</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <EmptyState v-else-if="!sshLogLoading" title="暂无 SSH 登录记录"
        :hint="sshLogSource === 'unavailable'
          ? '日志源不可用：可能是认证日志不存在，或当前账号无读取权限。'
          : '登录成功与失败的尝试都会记录在这里；从未有登录尝试时为空。'" />
      <div v-else class="skeleton box" />

      <p class="muted small log-total">
        共 {{ sshLogTotal }} 条{{ sshLogTruncated ? '（已达读取上限，仅展示最近 2000 条）' : '' }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.log-filter { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0 14px 10px; }
/* 全局 input/select{width:100%} 会把筛选控件各撑满一行：按控件实宽收敛 */
.log-filter .filter { width: auto; }
.log-inp { flex: 0 1 150px; }
.log-sel { flex: 0 1 140px; }
col.w-ltime { width: 150px; }
col.w-lip { width: 130px; }
col.w-luser { width: 110px; }
col.w-lres { width: 70px; }
col.w-lrisk { width: 110px; }
col.w-ldetail { width: auto; }
col.w-lact { width: 92px; }
.log-total { margin: 8px 14px 0; }
</style>
