<script setup lang="ts">
import { computed } from 'vue'
import { unsupportedReason, type CapabilityMap } from '@/api/types'
import HintTip from '@/components/HintTip.vue'
/**
 * 空状态 / 不可用状态。
 *
 * 关键：区分「没有数据」与「功能不可用」。后者必须说明原因，
 * 否则用户会以为面板坏了 —— 而不支持的原因恰恰来自能力矩阵。
 */
const props = defineProps<{
  title: string
  hint?: string
  /** 能力不支持时给出后端返回的 reason */
  reason?: string
}>()

/**
 * 能力位是**面板启动时探测一次并缓存**的（`state.capabilities`）。
 * 于是"我刚装好 nginx/openssl/docker，回来刷新页面按钮还是灰的"是预期行为——
 * 但不说清楚，用户只会认为面板坏了。故 `binary_missing` 时补一句重启提示。
 */
const needsRestart = computed(() => props.reason === 'binary_missing')

/**
 * reason 是后端枚举码（need_nginx / binary_missing …），直接渲染会露出机器码。
 * 复用全站能力位的中文映射；未知码给通用兜底；调用方传来的中文说明原样保留。
 */
const REASON_KEY = '__empty_state_reason__'
const reasonText = computed(() => {
  const r = props.reason
  if (!r) return ''
  const caps: CapabilityMap = { [REASON_KEY]: { supported: false, backend: null, reason: r } }
  const mapped = unsupportedReason(caps, REASON_KEY)
  if (mapped && mapped !== r) return mapped
  return /^[a-z_]+$/.test(r) ? '当前环境暂不支持该功能' : r
})
</script>

<template>
  <div class="empty">
    <!-- ⚠ #note 插槽在 .title **之外**：插进 .title 里会让 .title 的 textContent
         多出气泡图标节点，破坏「标题文本精确匹配」的断言（ExposeWizardView 行为测试
         就是按 .empty .title 的完整文本判定的）。气泡是浮层，不影响 .title 的文本。 -->
    <p class="title">{{ title }}</p>
    <div v-if="$slots.note" class="note-slot"><slot name="note" /></div>
    <p v-if="hint" class="hint">{{ hint }}</p>
    <p v-if="reason" class="reason">
      原因：{{ reasonText }}
      <!-- 「重启面板后才会重新检测」是静态补充说明，收进气泡（逐字保留原文） -->
      <HintTip v-if="needsRestart"
        text="能力在面板启动时探测；若组件是刚安装的，需重启面板后才会重新检测。"
        label="重启提示" />
    </p>
    <div v-if="$slots.cta" class="cta"><slot name="cta" /></div>
  </div>
</template>

<style scoped>
.empty { padding: 32px; text-align: center; border: 1px dashed var(--c-border); border-radius: var(--radius); }
.title { margin: 0 0 6px; font-size: var(--fs-14); }
/* 说明气泡的落位：居中，与标题同排。气泡本身是 Teleport 浮层，这里只占锚点。 */
.note-slot { display: flex; justify-content: center; margin: -2px 0 6px; }
.hint { margin: 0; font-size: var(--fs-13); color: var(--c-text-dim); }
.reason { margin: 6px 0 0; font-size: var(--fs-12); color: var(--c-warn); font-family: var(--mono); }
.cta { margin-top: 14px; display: flex; justify-content: center; }
</style>
