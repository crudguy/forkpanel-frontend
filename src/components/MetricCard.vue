<script setup lang="ts">
/** 指标卡：标签 + 大数值 + 可选占比图形（环形 / 细横条）+ 图标。不引图表库（保体积预算）。 */
import { computed } from 'vue'
import Icon from '@/components/Icon.vue'
import type { MetricTone } from '@/composables/metricTone'

const props = defineProps<{
  label: string
  value: string
  unit?: string
  /** 副行（总量 / 出站速率等次要读数）。**恒定预留一行高度**——同行内有无副行的
      卡片保持等高、数值行基线对齐（评估 B7）。 */
  sub?: string
  icon?: string
  progress?: number // 0-100
  /** 语义色。联合类型与阈值刻度见 composables/metricTone.ts（单一事实源）。
      **不传 = 中性灰**——此前基础样式是品牌橙，漏传会被误读为「主操作」（B5）。 */
  tone?: MetricTone
  /** 占比图形形态：`bar`（默认，6px 细横条）/ `ring`（右侧环形）。
   *  环只对**有上限**的占比成立；速率类（网络）没有分母，调用方不要传 progress。 */
  shape?: 'bar' | 'ring'
}>()

/** 环几何：直径 56 / 半径 24 / 描边 6（外径 54，四周留 1px 防圆头出框）。
 *  `RING_C` 是周长，`stroke-dasharray` 与之一致，`dashoffset` 反向表示已走弧长。 */
const RING_R = 24
const RING_C = 2 * Math.PI * RING_R

const pct = computed(() => Math.min(100, Math.max(0, props.progress ?? 0)))
const ringOn = computed(() => props.shape === 'ring' && props.progress !== undefined)
/** 同一张卡不会同时出现条与环；环优先，避免调用方两边都传时叠两个图形 */
const barOn = computed(() => props.progress !== undefined && !ringOn.value)
/** offset 越大弧越短；截到 2 位小数，别把长浮点写进 DOM 属性 */
const ringOffset = computed(() => +(RING_C * (1 - pct.value / 100)).toFixed(2))
const toneClass = computed(() => `tone-${props.tone ?? 'neutral'}`)
</script>

<template>
  <div class="card stat" :class="[toneClass, { 'with-ring': ringOn }]">
    <div class="head">
      <span v-if="icon" class="ico"><Icon :name="icon" :size="18" /></span>
      <span class="label">{{ label }}</span>
    </div>
    <!-- .val 用 flex + baseline：数值与单位**同基线、永不折行**。此前是行内混排，
         长复合值会把单位挤到第二行（实测「45.7 GB / 102.1 GB」折行、卡片基线参差）。 -->
    <div class="val"><span class="num">{{ value }}</span><em v-if="unit">{{ unit }}</em></div>
    <div class="sub">{{ sub ?? '' }}</div>
    <div v-if="barOn" class="progress">
      <i :style="{ width: pct + '%' }" />
    </div>
    <!-- 环：绝对定位在卡片右侧垂直居中，**不参与文本流**——有无环的两张卡
         label / 数值基线因此仍落在同一水平线（B7）。0% 不画弧：round 线帽会在
         起点留下一个 6px 圆点，看起来像「有一点点占用」。 -->
    <svg v-if="ringOn" class="ring" viewBox="0 0 56 56" aria-hidden="true">
      <circle class="ring-track" cx="28" cy="28" r="24" />
      <circle v-if="pct > 0" class="ring-arc" cx="28" cy="28" r="24"
        :stroke-dasharray="RING_C" :stroke-dashoffset="ringOffset"
        transform="rotate(-90 28 28)" />
    </svg>
  </div>
</template>

<style scoped>
.stat { display: flex; flex-direction: column; gap: 11px; position: relative; }
.head { display: flex; align-items: center; gap: 9px; }
/* tone → 颜色：**一处定义、三处消费**（图标底 / 横条 / 环弧）。
   基础（无 tone）= 中性 UI 灰，不再默认品牌橙（B5）——数据卡漏传 tone 不应看起来
   像主操作；品牌橙须显式 tone="primary"。数据系列色引用 --chart-*，与图表柱/线同源。 */
.stat { --tone-fg: var(--c-text-dim); --tone-bg: color-mix(in srgb, var(--c-text-dim) 16%, transparent); }
.tone-primary { --tone-fg: var(--c-primary); --tone-bg: var(--c-primary-soft); }
.tone-cyan { --tone-fg: var(--c-cyan); --tone-bg: color-mix(in srgb, var(--c-cyan) 14%, transparent); }
.tone-ok { --tone-fg: var(--c-ok); --tone-bg: var(--c-ok-soft); }
.tone-warn { --tone-fg: var(--c-warn); --tone-bg: var(--c-warn-bg); }
.tone-danger { --tone-fg: var(--c-danger); --tone-bg: var(--c-danger-soft); }
.tone-hot { --tone-fg: var(--chart-hot); --tone-bg: color-mix(in srgb, var(--chart-hot) 18%, transparent); }
.tone-cpu { --tone-fg: var(--chart-cpu); --tone-bg: color-mix(in srgb, var(--chart-cpu) 18%, transparent); }
.tone-load { --tone-fg: var(--chart-load); --tone-bg: color-mix(in srgb, var(--chart-load) 18%, transparent); }
.ico { width: 30px; height: 30px; border-radius: var(--radius-xs); display: grid; place-items: center;
      background: var(--tone-bg); color: var(--tone-fg); }
.label { font-size: var(--fs-12-5); color: var(--c-text-dim); }
.val { display: flex; align-items: baseline; gap: 5px; min-width: 0;
      font-size: var(--fs-26); font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1; }
.val .num { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.val em { font-style: normal; font-size: var(--fs-13); color: var(--c-text-dim); font-weight: 500; white-space: nowrap; }
/* 副行恒定占位：无副行的卡片也保留一行高度，同行卡片等高、数值行基线对齐（B7） */
.sub { min-height: 15px; font-size: var(--fs-12); color: var(--c-text-dim); line-height: 1.25;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.progress { height: 6px; }
/* 基础（无 tone）= 中性灰，理由同上；品牌橙渐变须显式 tone="primary" */
.progress > i { display: block; height: 100%; border-radius: 999px; background: var(--tone-fg); }
.tone-primary .progress > i { background: var(--gradient); }
/* 环形占比：右侧垂直居中，宽度固定。`right` 必须显式等于 `.card` 的 18px 内边距——
   absolute 的 right:0 对的是 padding box 外沿，测试实测环会贴到卡片边框上（距边 1px）。
   文本让出 68px（环 56 + 卡内边距 18 之外再留 12 的间距），让出的部分由 .val/.sub
   自己 ellipsis 兜底，而不是压到环上。 */
.ring { position: absolute; right: 18px; top: 50%; transform: translateY(-50%); width: 56px; height: 56px; }
.ring-track { fill: none; stroke: color-mix(in srgb, var(--c-text-dim) 22%, transparent); stroke-width: 6; }
.ring-arc { fill: none; stroke: var(--tone-fg); stroke-width: 6; stroke-linecap: round;
            transition: stroke-dashoffset .45s ease, stroke .3s ease; }
.with-ring .val, .with-ring .sub { padding-right: 68px; }
</style>
