<script setup lang="ts">
/** 指标卡：标签 + 可选占比图形（环形内嵌读数 / 细横条）+ 大数值 + 图标。不引图表库（保体积预算）。 */
import { computed } from 'vue'
import Icon from '@/components/Icon.vue'
import type { MetricTone } from '@/composables/metricTone'

const props = defineProps<{
  label: string
  /** 环形模式下这个值画在**环内**；横条模式仍是卡片主数值 */
  value: string
  unit?: string
  /** 副行第一行（已用/总量等绝对读数）。**恒定预留一行高度**——同行内有无副行的
      卡片保持等高、数值行基线对齐（评估 B7）。 */
  sub?: string
  /** 副行第二行（剩余百分比）。只在传值时多占一行；环高够用，不会把卡片撑高。 */
  sub2?: string
  icon?: string
  progress?: number // 0-100
  /** 语义色。联合类型与阈值刻度见 composables/metricTone.ts（单一事实源）。
      **不传 = 中性灰**——此前基础样式是品牌橙，漏传会被误读为「主操作」（B5）。 */
  tone?: MetricTone
  /** 占比图形形态：`bar`（默认，6px 细横条）/ `ring`（右侧环形，读数嵌在环内）。
   *  环只对**有上限**的占比成立；速率类（网络）没有分母，调用方不要传 progress。
   *  环内只能容下 4~5 个字符，调用方须传百分比（`74.8` + unit `%`）——
   *  绝对量（`1.3` + unit `TiB`）放不进环，应改由 sub 承载。 */
  shape?: 'bar' | 'ring'
}>()

/** 环几何：直径 80 / 半径 36 / 描边 6.5（外径 78.5，四周留 0.75px 防圆头出框）。
 *  直径卡在 80 是因为 5 列布局下卡片内宽只有 ~180：再大就会把副行挤成省略号
 *  （实测 `9.9 / 15.6 GiB` 在 76px 环下只剩 6px 余量）。`RING_C` 是周长，
 *  `dashoffset` 反向表示已走弧长。 */
const RING_R = 36
const RING_C = 2 * Math.PI * RING_R

const pct = computed(() => Math.min(100, Math.max(0, props.progress ?? 0)))
const ringOn = computed(() => props.shape === 'ring' && props.progress !== undefined)
/** 同一张卡不会同时出现条与环；环优先，避免调用方两边都传时叠两个图形 */
const barOn = computed(() => props.progress !== undefined && !ringOn.value)
/** offset 越大弧越短；截到 2 位小数，别把长浮点写进 DOM 属性 */
const ringOffset = computed(() => +(RING_C * (1 - pct.value / 100)).toFixed(2))
const toneClass = computed(() => `tone-${props.tone ?? 'neutral'}`)
/** 环内字号自适应：内径 67px。`47.4`(4 字符) 用 22、`100.0`(5 字符) 降到 20、
 *  再长就 18——免得 100% 这种极值把数字顶出环外。 */
const ringFont = computed(() => {
  const n = (props.value ?? '').length
  return n <= 4 ? 22 : n === 5 ? 20 : 18
})
</script>

<template>
  <div class="card stat" :class="[toneClass, { 'with-ring': ringOn }]">
    <div class="body">
      <div class="head">
        <span v-if="icon" class="ico"><Icon :name="icon" :size="18" /></span>
        <span class="label">{{ label }}</span>
      </div>
      <!-- 环形模式把读数搬进环里，卡片主数值不再重复占一行 -->
      <div v-if="!ringOn" class="val"><span class="num">{{ value }}</span><em v-if="unit">{{ unit }}</em></div>
      <div class="sub">
        <span>{{ sub ?? '' }}</span>
        <span v-if="sub2" class="sub2">{{ sub2 }}</span>
      </div>
      <div v-if="barOn" class="progress">
        <i :style="{ width: pct + '%' }" />
      </div>
    </div>
    <!-- 环：绝对定位在右侧垂直居中，**不参与文本流**——同行卡片的 label / 副行仍落在
         同一水平线（B7）。环内读数单独一层，0% 时只画轨道不画弧（round 线帽会在
         起点留下一个 6px 圆点，看起来像「有一点点占用」）。 -->
    <div v-if="ringOn" class="ring-wrap">
      <svg class="ring" viewBox="0 0 80 80" aria-hidden="true">
        <circle class="ring-track" cx="40" cy="40" r="36" />
        <circle v-if="pct > 0" class="ring-arc" cx="40" cy="40" r="36"
          :stroke-dasharray="RING_C" :stroke-dashoffset="ringOffset"
          transform="rotate(-90 40 40)" />
      </svg>
      <span class="ring-val">
        <span class="rv-in">
          <span class="rn" :style="{ fontSize: ringFont + 'px' }">{{ value }}</span>
          <em v-if="unit" class="ru">{{ unit }}</em>
        </span>
      </span>
    </div>
  </div>
</template>

<style scoped>
.stat { display: flex; flex-direction: column; gap: 11px; position: relative; min-width: 0; }
/* body 恒为 flex 列：横条模式等价于原来的「.stat 直接排 head/val/sub/bar」，
   环形模式下 flex-grow 撑满卡片高度，把 label 钉顶、副行钉底（space-between）。 */
.body { display: flex; flex-direction: column; gap: 11px; flex: 1 1 auto; min-width: 0; }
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
/* 标签恒单行：环形模式下左侧只剩 ~67px，中文标签一旦被压缩就会**竖排**
   （实测「负载」被挤成 21px、两字摞成两行）。宁可省略号，也不让标签换行。 */
.label { font-size: var(--fs-12-5); color: var(--c-text-dim); min-width: 0;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.val { display: flex; align-items: baseline; gap: 5px; min-width: 0;
      font-size: var(--fs-26); font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1; }
.val .num { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.val em { font-style: normal; font-size: var(--fs-13); color: var(--c-text-dim); font-weight: 500; white-space: nowrap; }
/* 副行恒定占位：无副行的卡片也保留一行高度，同行卡片等高、数值行基线对齐（B7）
   两行形态（sub2）用 flex column 承载；环 80px 的 min-height 足够，不会撑高卡片。
   行距 5px + 主次分层：第一行绝对量用主文字色，第二行剩余% 小一号、淡一档——
   原先两行各 15px、间距仅 2px，实测挤成一团。 */
.sub { min-height: 15px; font-size: var(--fs-12); color: var(--c-text-dim); line-height: 1.25;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sub:has(.sub2) { display: flex; flex-direction: column; justify-content: center; gap: 20px; }
.sub > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sub:has(.sub2) > span:first-child { color: var(--c-text); font-weight: 500; }
.sub2 { font-size: 11px; opacity: .72; }
.progress { height: 6px; }
/* 基础（无 tone）= 中性灰，理由同上；品牌橙渐变须显式 tone="primary" */
.progress > i { display: block; height: 100%; border-radius: 999px; background: var(--tone-fg); }
.tone-primary .progress > i { background: var(--gradient); }
/* ── 环形布局 ── */
/* 环的直径只在这里定义一次：body 的最小高度、环容器尺寸都读它，改尺寸不会漏改一处。 */
/* label 钉顶、副行钉底（space-between），与右侧居中的环形成稳定的边框对齐；
   左侧因此不会因为少了主数值行而缩成一团。 */
.with-ring .body { justify-content: space-between; gap: 8px; }
/* 环是绝对定位、不占文本流，**必须**由 body 撑出最小高度：整行都是环形卡时
   没有「无环卡」来撑行高，卡片会塌到 head+sub 的 55px，环直接压出卡片边界
   （监控页实测 91px 高、环上下贴边）。80px = 环径，卡片因此保持 18px 内边距。 */
.with-ring .body { min-height: var(--ring-size); }
/* 环形模式下图标与间距各收一档：5 列时左侧只有 ~67px（内容宽 177 − 环占位 110），
   30px 图标 + 9px 间距 + 两字标签要 64px，几乎贴死；收到 24/7 后余 11px，
   且环是视觉主体、图标小一号反而主次更清楚。 */
.with-ring .ico { width: 24px; height: 24px; border-radius: var(--radius-chip); }
.with-ring .head { gap: 7px; }
/* 环占位宽度：80 + 距卡右 18 + 与文字间距 12 = 110。环半径已把卡片内宽吃掉一半，
   副行必须靠 padding 让出位置，否则会被环压住（或被 ellipsis 截没）。 */
.with-ring .body { padding-right: 110px; }
/* right 必须显式等于 .card 的 18px 内边距——absolute 的 right:0 对的是 padding box
   外沿，实测会贴到卡片边框上（距边 1px）。 */
.ring-wrap { position: absolute; right: 18px; top: 50%; transform: translateY(-50%);
             width: var(--ring-size); height: var(--ring-size); }
.ring { display: block; width: 100%; height: 100%; }
.ring-track { fill: none; stroke: color-mix(in srgb, var(--c-text-dim) 22%, transparent); stroke-width: 6.5; }
.ring-arc { fill: none; stroke: var(--tone-fg); stroke-width: 6.5; stroke-linecap: round;
            transition: stroke-dashoffset .45s ease, stroke .3s ease; }
/* 环内读数：grid 居中保证圆心位置只由容器决定，内层 flex 负责数字与单位的基线对齐 */
.ring-val { position: absolute; inset: 0; display: grid; place-items: center; }
.rv-in { display: flex; align-items: baseline; gap: 1px; line-height: 1; }
.rn { font-weight: 700; font-variant-numeric: tabular-nums; }
.ru { font-style: normal; font-size: 11px; color: var(--c-text-dim); font-weight: 500; }
</style>
