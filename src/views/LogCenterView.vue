<script setup lang="ts">
/**
 * 日志中心容器：系统 / 应用 / 网站 / WAF / SSH 登录 / 审计 的统一入口。
 *
 * - Tab 用**子路由**承载（/logs、/logs/apps…）：可深链、可刷新、标题随 meta.title 变化；
 *   旧路由 /audit 在路由表重定向，老链接不断。
 * - 系统/应用/网站三类复用 LogsView（只按 scope 过滤来源）；WAF / SSH 走各自的结构化事件视图。
 *   各模块自身的日志功能（应用日志弹窗、站点日志弹窗、WAF 页「日志与告警」、安全中心 SSH 记录）
 *   保持不动——这里是聚合视图，不是替代品。
 * - 每个 Tab 按**自身权限点**单独控制可见性（判定口径与侧边栏同一套 whyDisabledForPath，
 *   避免两处规则漂移）；无权限者不会看到该 Tab。
 */
import { computed } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { whyDisabledForPath } from '@/composables/navPolicy'
import TabBar from '@/components/TabBar.vue'

const auth = useAuthStore()

const tabs = computed(() => {
  // 系统日志 Tab 保持常显（与拆 Tab 前一致）：只有 audit.view 的账号也能到达 /logs，
  // 页面自身会给出「无 log.view」的说明，而不是在 Tab 条上凭空消失一个入口。
  const list: { to: string; label: string }[] = [{ to: '/logs', label: '系统日志' }]
  const extra = [
    { to: '/logs/apps', label: '应用日志' },
    { to: '/logs/sites', label: '网站日志' },
    { to: '/logs/waf', label: 'WAF 日志' },
    { to: '/logs/ssh', label: 'SSH 登录' },
  ]
  // whyDisabledForPath 返回 null 表示当前账号可用
  for (const t of extra) {
    if (whyDisabledForPath(auth, t.to) === null) list.push(t)
  }
  if (whyDisabledForPath(auth, '/logs/audit') === null) {
    list.push({ to: '/logs/audit', label: '审计日志' })
  }
  return list
})
</script>

<template>
  <div class="log-center">
    <TabBar :tabs="tabs" sticky />
    <RouterView />
  </div>
</template>

<style scoped>
.log-center { display: flex; flex-direction: column; gap: 16px; }
</style>
