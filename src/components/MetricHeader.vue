<script lang="ts">
import type { MetricTone } from '@/composables/metricTone'

/** 指标头数据项。导出给两个监控页做类型标注，避免各自复制一份接口后漂移。 */
export interface MetricItem {
  /** 卡片标识（概览页布局个性化用：cpu/mem/disk/load/net；其余场景可省略） */
  id?: string
  label: string
  /** 已格式化的数值（脚本侧完成 toFixed 等） */
  value: string
  unit?: string
  /** 副行（总量 / 出站速率等）；见 MetricCard 的恒定预留行说明 */
  sub?: string
  icon?: string
  /** 语义色。类型与阈值刻度见 composables/metricTone.ts（单一事实源，勿在此另写联合） */
  tone?: MetricTone
  progress?: number
  /** 占比图形形态，透传给 MetricCard；默认细横条，占用率类传 'ring' */
  shape?: 'bar' | 'ring'
}
</script>

<script setup lang="ts">
/**
 * 指标头（评估报告 A2）：监控页顶部的四项读数条（CPU / 内存 / 负载 / 磁盘）。
 *
 * 为什么抽成组件：同类卡片曾在几个页面各写一份，一处改了另一处忘了、读数口径也漂；
 * 收敛成一个组件后，取值来源与「采样于 HH:mm:ss」的标注方式只有一份实现。
 *
 * ⚠ 当前唯一消费方是「实时趋势」(SystemView)。「专业快照」页已移除同款卡片：
 * 那四项在它下方的分区里逐项展开，再摆汇总条就是同一批数据的第二次表述
 * （且两处取自不同时点，同一内存会出现两个数）。
 */
import MetricCard from '@/components/MetricCard.vue'
import Icon from '@/components/Icon.vue'
import { fmtHms } from '@/api/types'

defineProps<{
  items: MetricItem[]
  /** 采样时刻（Unix 秒）。标注出来，避免读数被误读为"打开页面的那一刻" */
  sampledAt?: number | null
  /** 悬浮说明：数据来源与刷新口径 */
  sourceHint?: string
}>()

</script>

<template>
  <div class="mh">
    <div class="grid" :class="`cols-${items.length}`">
      <MetricCard v-for="it in items" :key="it.label" v-bind="it" />
    </div>
    <p class="cap" :title="sourceHint">
      <Icon name="clock" :size="12" class="cap-ico" />
      采样于 {{ fmtHms(sampledAt) }}<slot name="extra" />
    </p>
  </div>
</template>

<style scoped>
.mh { display: flex; flex-direction: column; }
.cap {
  margin: 8px 2px 0; align-self: flex-end;
  display: inline-flex; align-items: center; gap: 5px;
  font-size: var(--fs-12); color: var(--c-text-mute);
}
.cap-ico { flex: none; }
</style>
