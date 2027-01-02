<script setup lang="ts">
/**
 * 计划任务「执行频率」快捷设置栏。
 *
 * 对外仍只是一个标准 cron 字符串（v-model），后端契约零改动；
 * 对内把每 N 分钟 / 每小时 / 每天 / 每周 / 每月收敛成看得懂的控件。
 * 手写的复杂表达式原样回显，不改写、不吞掉。
 */
import { ref, watch } from 'vue'
import HintTip from '@/components/HintTip.vue'
import {
  parseCronSchedule, cronScheduleToCron, type CronScheduleView, type CronMode,
} from '@/composables/cronSchedule'

const props = defineProps<{
  modelValue: string
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()

const view = ref<CronScheduleView>(parseCronSchedule(props.modelValue))

// 空表达式时主动落入默认频率：快捷栏已经显示「每天 03:00」，表单里却没有值
// 会让创建按钮一直禁用。预填一次即可，后续改动仍由用户决定。
if (!(props.modelValue ?? '').trim()) {
  emit('update:modelValue', cronScheduleToCron(view.value))
}

/**
 * 外部改值（模板填充、打开别的任务、创建后重置）时重新解析。
 * 判据是「新值与当前可视化状态生成的表达式不同」，避免自己 emit 后的回声
 * 把用户正在编辑的中间态（如 time 输入到一半）冲掉。
 */
watch(() => props.modelValue, (v) => {
  if ((v ?? '').trim() !== cronScheduleToCron(view.value).trim()) {
    view.value = parseCronSchedule(v ?? '')
  }
})

function push() { emit('update:modelValue', cronScheduleToCron(view.value)) }
function setMode(v: string) { view.value = { ...view.value, mode: v as CronMode }; push() }
function setEvery(e: Event) { view.value = { ...view.value, every: Number((e.target as HTMLInputElement).value) }; push() }
function setTime(e: Event) { view.value = { ...view.value, time: (e.target as HTMLInputElement).value }; push() }
function setWeekday(v: string) { view.value = { ...view.value, weekday: v }; push() }
function setMonthday(v: string) { view.value = { ...view.value, monthday: v }; push() }
/**
 * 直接发出用户敲入的原值：走 cronScheduleToCron 会把中间态 trim 掉，
 * 输入到一半的空格会被吞。watch 的比较口径与该值一致，不会引发回声重置。
 */
function setCustom(e: Event) {
  const v = (e.target as HTMLInputElement).value
  view.value = { ...view.value, mode: 'custom', custom: v }
  emit('update:modelValue', v)
}

const timed = () => view.value.mode === 'daily' || view.value.mode === 'weekly' || view.value.mode === 'monthly'
</script>

<template>
  <div class="cron-sched">
    <span class="cron-sched-title">执行频率</span>
    <div class="cron-sched-row">
      <select :value="view.mode" :class="{ 'mode-every': view.mode === 'every' }" :disabled="disabled" aria-label="快捷设置执行频率"
        @change="setMode(($event.target as HTMLSelectElement).value)">
        <option value="every">每 N 分钟</option>
        <option value="hourly">每小时</option>
        <option value="daily">每天</option>
        <option value="weekly">每周</option>
        <option value="monthly">每月</option>
        <option value="custom">自定义</option>
      </select>

      <label v-show="view.mode === 'custom'" class="cron-expr-label">表达式
        <input class="cron-expr-input" :value="view.custom || modelValue" :disabled="disabled"
          aria-label="表达式" placeholder="0 3 * * *" @input="setCustom" />
        <HintTip
          text="按当前平台的 cron 格式填写（分 时 日 月 周）。格式有误会在下方原样提示。"
          label="表达式说明" />
      </label>

      <label v-if="view.mode === 'every'">
        <input type="number" min="1" max="59" placeholder="分钟" :value="view.every" :disabled="disabled" aria-label="间隔分钟数"
          @input="setEvery" />
      </label>

      <label v-if="timed()">
        <input type="time" :value="view.time" :disabled="disabled" aria-label="执行时间" @input="setTime" />
      </label>

      <label v-if="view.mode === 'weekly'">
        <select :value="view.weekday" :disabled="disabled" aria-label="执行星期"
          @change="setWeekday(($event.target as HTMLSelectElement).value)">
          <option value="1">周一</option>
          <option value="2">周二</option>
          <option value="3">周三</option>
          <option value="4">周四</option>
          <option value="5">周五</option>
          <option value="6">周六</option>
          <option value="0">周日</option>
        </select>
      </label>

      <label v-if="view.mode === 'monthly'">
        <select :value="view.monthday" :disabled="disabled" aria-label="执行日期"
          @change="setMonthday(($event.target as HTMLSelectElement).value)">
          <option v-for="d in 31" :key="d" :value="String(d)">{{ d }} 日</option>
        </select>
      </label>
    </div>
  </div>
</template>

<style scoped>
.cron-sched { display: flex; flex-direction: column; align-items: stretch; gap: 3px; min-width: 0; margin-bottom: 10px; }
.cron-sched-title { font-size: var(--fs-12); color: var(--c-text-dim); }
.cron-sched-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.cron-sched select, .cron-sched input { height: 38px; }
.cron-sched select { width: 100px; min-width: 0; }
/* 只有「每 N 分钟」需要 124px 显示全文案；其余模式 88px 足够，
   省下的宽度让 1366/1280 档末列的下拉+时间框仍在同一行。 */
.cron-sched-row > select:first-child { width: 88px; }
.cron-sched-row > select.mode-every { width: 124px; }
.cron-sched input[type='number'] { width: 96px; }
/* 自定义模式表达式框与下拉同排。整行必须有布局约束：label 默认是 block、
   input 又宽 100%，气泡图标会先占掉首行，把输入框挤到第二行 ⇒ 整个字段从
   38px 涨到 53px、把「回调与频率」网格行撑高 10px。故 label 自身改成横向
   flex（输入框可伸缩、气泡跟在输入框右侧），文字用 font-size:0 保留给测试定位。 */
.cron-sched .cron-expr-label { display: flex; flex-direction: row; align-items: center;
  flex: 1 1 200px; min-width: 0; font-size: 0; }
.cron-sched .cron-expr-input { flex: 1 1 auto; width: auto; min-width: 0; font-size: var(--fs-13); }
/* 原生时间控件在深色主题下需显式声明配色，否则弹出的时间面板是白底黑字。 */
.cron-sched input[type='time'] { width: 100px; color-scheme: dark; }
</style>
