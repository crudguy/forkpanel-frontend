<script setup lang="ts">
/**
 * 应用日志弹窗：展示应用对应 systemd 单元（`panel-app-<name>.service`）的 journal 输出。
 *
 * 读取与跟随**完全复用** useServiceLogs（与服务详情「日志」页签同一实现）：
 * 一次性读取最近 200 行（`/services/{unit}/journal`），实时跟随走 SSE
 * （`/services/{unit}/journal/stream`）。本组件只承担弹窗骨架与打开/关闭时的
 * 生命周期——换应用时的序号守卫、断线重连上限、滚底节流都在 composable 里。
 *
 * 为什么关闭时必须 closeFollow + teardown：SSE 是长连接，弹窗关掉后若不断开，
 * 后台会一直推送并入栈，用户看不见却持续吃内存与连接配额。
 */
import { ref, computed, watch, onUnmounted } from 'vue'
import { useModal } from '@/composables/useModal'
import { useServiceLogs } from '@/composables/useServiceLogs'
import type { AppInfo } from '@/api/types'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'

const props = defineProps<{
  open: boolean
  /** 目标应用；null 仅出现在关闭态（打开前由父级赋值） */
  app: AppInfo | null
}>()
const emit = defineEmits<{ (e: 'close'): void }>()

const box = ref<HTMLElement | null>(null)
const { close: modalClose } = useModal(() => props.open, box, () => emit('close'))

const unit = computed(() => props.app?.unit ?? '')
const {
  journal, jLoading, jError, jTimedOut, logEl, follow,
  loadJournal, toggleFollow, closeFollow, teardown,
} = useServiceLogs({
  serviceName: computed(() => props.app?.unit || null),
  unit,
})

// 打开即读一次；换应用（理论上需先关后开）同样从头开始。
// 关闭时主动断流：v-if 只隐藏 DOM，不会停掉 EventSource。
watch([() => props.open, () => props.app?.unit], ([open]) => {
  closeFollow()
  follow.value = false
  if (!open) { teardown(); return }
  void loadJournal()
})
onUnmounted(teardown)
</script>

<template>
  <Teleport to="body">
  <div v-if="open" class="mask" @click.self="modalClose">
    <div ref="box" class="modal wide app-log-modal" role="dialog" aria-modal="true"
      :aria-label="`应用日志 ${app?.name ?? ''}`">
      <div class="modal-head">
        <h3 class="modal-title">
          应用日志<span v-if="app" class="app-name mono">{{ app.name }}</span>
          <HintTip wide label="应用日志说明">
            <p>应用 <b>{{ app?.name }}</b> 的 systemd 单元 <code>{{ unit }}</code> 的 journal 输出。
              默认读取最近 200 行，可点「实时跟随」持续接收新日志（保持到弹窗关闭）。</p>
          </HintTip>
        </h3>
        <button class="modal-close" type="button" aria-label="关闭" @click="modalClose">
          <Icon name="close" :size="16" />
        </button>
      </div>

      <div class="sec-head log-bar">
        最近日志
        <span v-if="follow" class="badge badge-ok">
          <span class="dot ok" /> 实时跟随中
        </span>
        <!-- 读超时不等于「没有日志」：后端如实回传 timed_out，这里必须显式说出来 -->
        <span v-else-if="jTimedOut" class="badge badge-warn">读取超时 · 结果不完整</span>
        <span class="spacer" />
        <button class="btn-ghost btn-sm" :class="{ 'tab-active': follow }" @click="toggleFollow">
          <Icon name="refresh" :size="14" /> {{ follow ? '停止跟随' : '实时跟随' }}
        </button>
        <RefreshBtn :disabled="jLoading || follow" sm @click="loadJournal" />
      </div>

      <p v-if="jError" class="err" role="alert">{{ jError }}</p>
      <pre v-if="jLoading" class="skeleton log-skeleton" />
      <pre v-else-if="journal.length" ref="logEl" class="out">{{ journal.join('\n') }}</pre>
      <!-- 空列表有两种原因：应用真没输出 / 读取被砍断，措辞必须分开 -->
      <p v-else class="empty-inline">{{ jTimedOut ? '读取超时，未取到日志' : '暂无日志输出' }}</p>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
/* 日志行较长：比公共 .modal.wide（620px）再宽一档，窄屏仍留边距。 */
.modal.wide.app-log-modal { width: min(820px, 94vw); }
.app-name { margin-left: 8px; font-size: var(--fs-14); font-weight: 500; color: var(--c-text-dim); }
.log-bar { margin-bottom: 10px; }
.log-skeleton { height: 260px; margin: 0; }
.out {
  margin: 0; padding: 12px 14px; background: var(--c-bg); border: 1px solid var(--c-border);
  border-radius: var(--radius-sm); font-family: var(--mono); font-size: var(--fs-12-5);
  line-height: 1.6; white-space: pre-wrap; word-break: break-all;
  height: 58vh; overflow: auto;
}
.tab-active { color: var(--c-primary); border-color: var(--c-primary); }
</style>
