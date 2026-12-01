<script setup lang="ts">
/**
 * 指标卡骨架：形状与 MetricCard 完全一致（图标+标签头 / 大数值 / 副行 / 占比图形），
 * 仅用公共 `.skeleton` 脉冲占位。
 *
 * 为什么单独抽：首屏此前用 `v-for i in 5` + 写死 `height:96px` 的方块当骨架（见
 * DashboardView 旧实现），与实际 MetricCard 的高度/内部分栏对不上——数据到达瞬间
 * 整块跳动、且与各卡基线不齐，看起来像"刷新了两下"。这里复用真实卡片的栅格与间距，
 * 只把内容换成占位条，加载完成无缝替换、零跳动。
 *
 * `progress` / `ring` 透传：MetricCard 仅在有 `progress` 时渲染占比图形、且形态由
 * `ring` 决定，骨架同步才不会有"加载时少一块、到达后多一块"的高度差。
 * 环形模式下 MetricCard 不渲染大数值行（读数在环内），骨架同样要省掉那一行。
 */
defineProps<{ progress?: boolean; ring?: boolean }>()
</script>

<template>
  <div class="card stat" :class="{ 'with-ring': ring && progress }" aria-hidden="true">
    <div class="body">
      <div class="head">
        <span class="ico skeleton" />
        <span class="sk-label skeleton" />
      </div>
      <div v-if="!(ring && progress)" class="val"><span class="sk-num skeleton" /></div>
      <div class="sub"><span class="sk-sub skeleton" /></div>
      <div v-if="progress && !ring" class="progress"><i class="skeleton sk-bar" /></div>
    </div>
    <!-- 环占位：同 MetricCard 的定位与尺寸（80px，right 对齐 .card 的 18px 内边距），
         圆形遮罩比方块更接近成品轮廓 -->
    <span v-if="progress && ring" class="ring skeleton" />
  </div>
</template>

<style scoped>
/* 与 MetricCard 同栅格、同间距：替换时零跳动 */
.stat { display: flex; flex-direction: column; gap: 11px; position: relative;
        min-width: 0; }
.body { display: flex; flex-direction: column; gap: 11px; flex: 1 1 auto; min-width: 0; }
.head { display: flex; align-items: center; gap: 9px; }
.ico { width: 30px; height: 30px; border-radius: var(--radius-xs); flex: none; }
.sk-label { height: 12px; width: 44%; border-radius: var(--radius-chip); }
.with-ring .ico { width: 24px; height: 24px; border-radius: var(--radius-chip); }
.with-ring .head { gap: 7px; }
.val { display: flex; align-items: baseline; gap: 5px; }
.sk-num { height: 26px; width: 56%; border-radius: var(--radius-chip); }
.sub { min-height: 15px; }
.sk-sub { display: inline-block; height: 12px; width: 72%; border-radius: var(--radius-chip); }
.progress { height: 6px; }
.sk-bar { display: block; height: 100%; border-radius: 999px; }
.with-ring .body { justify-content: space-between; gap: 8px; padding-right: 110px;
                   min-height: var(--ring-size); }
.ring { position: absolute; right: 18px; top: 50%; transform: translateY(-50%);
        width: var(--ring-size); height: var(--ring-size); border-radius: 50%; }
</style>
