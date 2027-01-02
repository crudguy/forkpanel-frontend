<script setup lang="ts">
/**
 * 软件操作进度弹窗（安装 / 卸载 / 升级 / 切换版本共用）。
 *
 * 原先进度条内联在软件页顶部：提交安装后弹窗关闭、页面顶部突然长出一条卡片，
 * 既打断页面布局，也容易被滚动位置遮住。改为模态弹窗原地反馈：
 * 提交成功后由父组件把 `tasks` 里新增的那条交给本弹窗展示，直到用户关闭。
 *
 * 多任务并行时逐条列出：后提交的包任务先停在「排队中」——后端按 Package 组
 * 串行，等前一条释放 apt/dpkg 锁后自动开始（不是失败）。
 *
 * 关闭语义：右上角 X、底部「关闭」与点遮罩/Esc 都是「收起弹窗并移除全部任务行」
 * （后端任务本身继续执行）。
 */
import { computed, ref } from 'vue'
import { useModal } from '@/composables/useModal'
import { TASK_FINISHED, taskStateBadge, taskStateLabel } from '@/api/types'
import type { TaskWatch } from '@/composables/usePackageTaskStream'
import Icon from '@/components/Icon.vue'

const props = defineProps<{
  open: boolean
  tasks: TaskWatch[]
}>()
const emit = defineEmits<{
  (e: 'close'): void
}>()

const hasRunning = computed(() =>
  props.tasks.some(t => !TASK_FINISHED.has(t.state)))

const box = ref<HTMLElement | null>(null)
const { close: modalClose } = useModal(() => props.open, box, () => emit('close'))
</script>

<template>
  <Teleport to="body">
  <div v-if="open" class="mask" @click.self="modalClose">
    <div ref="box" class="modal stack" role="dialog" aria-modal="true" aria-label="软件操作进度">
      <div class="modal-head">
        <h3 class="modal-title">
          <Icon name="terminal" :size="16" /> 软件操作进度
        </h3>
        <button class="modal-close" type="button" aria-label="关闭" @click="modalClose">
          <Icon name="close" :size="16" />
        </button>
      </div>
      <div class="task-list">
        <div v-for="t in tasks" :key="t.id" class="ts-row">
          <div class="ts-head">
            <strong>{{ t.label }}</strong>
            <span class="badge" :class="taskStateBadge(t.state)"
                  :title="t.state === 'queued' ? '等待前一个软件操作释放 apt/dpkg 锁，会自动开始' : undefined">
              {{ taskStateLabel(t.state) }} {{ t.percent }}%
            </span>
          </div>
          <div class="progress"><i :style="{ width: t.percent + '%' }" /></div>
          <pre v-if="t.out?.length" class="out">{{ t.out.join('\n') }}</pre>
        </div>
      </div>
      <div class="modal-foot">
        <div class="modal-actions">
          <button class="btn-ghost" type="button" @click="modalClose">
            {{ hasRunning ? '后台继续执行并关闭' : '关闭' }}
          </button>
        </div>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
.task-list { display: flex; flex-direction: column; gap: 14px; max-height: 60vh; overflow: auto; }
.ts-row + .ts-row { padding-top: 14px; border-top: 1px solid var(--c-border); }
.ts-head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.ts-head strong { font-size: var(--fs-13-5); }
/* 进度条复用 main.css 的公共 .progress（高度/圆角/渐变/过渡只有一处实现） */
.out { margin: 10px 0 0; padding: 12px 14px; background: var(--c-bg); border: 1px solid var(--c-border);
       border-radius: var(--radius-sm); font-family: var(--mono); font-size: var(--fs-12-5);
       white-space: pre-wrap; word-break: break-all; max-height: 300px; overflow: auto; }
</style>
