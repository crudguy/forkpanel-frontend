<script setup lang="ts">
/**
 * 日志中心「SSH 登录」Tab：sshd 的登录成功 / 失败 / 疑似爆破记录。
 *
 * 状态、筛选与就地封禁完全复用 `useSshLogins`（安全中心同一实现）：
 * 本页只把这份日志放进统一入口，不改安全中心的任何行为；
 * 封禁仍是「防火墙权限 + fail2ban 能力位」双门控，不可用时如实显示「不可管理」。
 */
import { onMounted } from 'vue'
import Icon from '@/components/Icon.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import SshLoginTable from '@/components/SshLoginTable.vue'
import { useSshLogins } from '@/composables/useSshLogins'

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
          <option value="probe">扫描/探测</option>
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

      <SshLoginTable :rows="sshLogRows" :loading="sshLogLoading" :can-ban-ip="canBanIp"
        :ban-busy="banBusy" :source="sshLogSource" @ban="banFromLog" />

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
.log-total { margin: 8px 14px 0; }
</style>
