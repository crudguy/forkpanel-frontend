<script setup lang="ts">
/**
 * WAF 威胁事件表（WAF 页「日志与告警」与日志中心「WAF 日志」共用）。
 *
 * 为什么抽出来：这两处此前各写一份 8 列表格与列宽。抽之前列宽已经在漂移
 * （同一张表在两个页面宽度不同，宽屏下一处截断、一处留白），改口径要改两遍；
 * 体积上也是两份模板 + 两份 scoped CSS。
 *
 * 口径单一来源：状态码/规则的翻译走 `useWafEvents` 导出的纯函数，
 * 本组件只负责把事件渲染成行，不重新定义任何文案。
 */
import { fmtDateTime, type BlockEvent } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import { evtRuleLabel, evtStatusLabel } from '@/composables/useWafEvents'

defineProps<{
  events: BlockEvent[]
  loading: boolean
  /** 页面级错误：非空时不显示空态（错误条由调用页渲染，避免同一条错误出现两次） */
  error?: string
  /** 表格可访问名称：两页语义不同（拦截事件 / WAF 威胁日志） */
  label: string
  emptyTitle: string
  emptyHint: string
}>()
</script>

<template>
  <div v-if="events.length" class="t-scroll">
    <table class="fixed" :aria-label="label" v-table-nav>
      <colgroup>
        <col class="w-ets" /><col class="w-etsite" /><col class="w-etip" /><col class="w-etm" />
        <col class="w-eturi" /><col class="w-etst" /><col class="w-etrule" /><col class="w-etua" />
      </colgroup>
      <thead><tr>
        <th scope="col">时间</th><th scope="col">站点</th><th scope="col">来源 IP</th>
        <th scope="col" class="col-opt">方法</th><th scope="col">路径</th><th scope="col">状态</th>
        <th scope="col">命中规则</th><th scope="col" class="col-opt">UA</th>
      </tr></thead>
      <tbody>
        <tr v-for="e in events" :key="e.id">
          <td class="mono dim nowrap">{{ fmtDateTime(e.ts) }}</td>
          <td class="ellipsis-col" :title="e.site">{{ e.site }}</td>
          <td class="mono">{{ e.remote_addr }}</td>
          <td class="col-opt mono">{{ e.method }}</td>
          <td class="mono ellipsis-col" :title="e.uri">{{ e.uri }}</td>
          <td><span class="badge" :class="e.status === 429 ? 'badge-info' : 'badge-danger'">{{ e.status }} {{ evtStatusLabel(e.status) }}</span></td>
          <td class="ellipsis-col" :title="e.rule || '未归因'">{{ evtRuleLabel(e.rule) }}</td>
          <td class="mono dim ellipsis-col col-opt" :title="e.user_agent">{{ e.user_agent }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <EmptyState v-else-if="!loading && !error" :title="emptyTitle" :hint="emptyHint" />
  <div v-if="loading" class="skeleton box" />
</template>

<style scoped>
/* 8 列共用一份列宽：两页只要渲染这张表就是同一套几何，不再各自维护一份。
   路径列是唯一弹性列（吸收余量），其余按「时间戳 / IP / 方法 / 状态徽章 / 规则名 / UA」实宽定。 */
col.w-ets { width: 150px; }
col.w-etsite { width: 90px; }
col.w-etip { width: 120px; }
col.w-etm { width: 60px; }
col.w-eturi { width: auto; }
col.w-etst { width: 116px; }
col.w-etrule { width: 104px; }
col.w-etua { width: 150px; }
</style>
