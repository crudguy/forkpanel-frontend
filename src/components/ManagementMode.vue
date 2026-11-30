<script setup lang="ts">
/**
 * 管理模式（TOTP 二次提权）入口。
 *
 * 为什么需要一个常驻控件：后端对高危操作返回 10013，但没有入口的话用户只会
 * 看到「需要提权」却不知道去哪做。本控件既提供主动入口，也监听 10013 事件
 * 自动弹出口令框（见 api/client.ts 的错误映射）。
 *
 * 倒计时只信 /auth/me 下发的 elevated_until；提权是内存态，进程重启后端归零，
 * 前端读到 0 就自然退回未提权，不会把时效态缓存成长期权限。
 */
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { errorText } from '@/api/client'
import { toast } from '@/composables/useToast'
import { useModal } from '@/composables/useModal'
import Icon from '@/components/Icon.vue'

const auth = useAuthStore()
const open = ref(false)
const code = ref('')
const err = ref('')
const busy = ref(false)
const now = ref(Math.floor(Date.now() / 1000))
let timer: ReturnType<typeof setInterval> | undefined

const until = computed(() => auth.me?.elevated_until ?? 0)
const remaining = computed(() => Math.max(0, until.value - now.value))
const elevated = computed(() => remaining.value > 0)
const clock = computed(() =>
  `${Math.floor(remaining.value / 60)}:${String(remaining.value % 60).padStart(2, '0')}`)
const canElevate = computed(() =>
  (auth.can('system.manage') || auth.can('security.manage')) && !!auth.me?.mfa_enabled)

function ask() {
  if (!auth.me?.mfa_enabled) {
    toast('请先在「安全」页绑定两步验证')
    return
  }
  open.value = true
  err.value = ''
  code.value = ''
}

async function submit() {
  if (busy.value || !code.value.trim()) return
  busy.value = true
  err.value = ''
  try {
    const exp = await auth.elevate(code.value.trim())
    now.value = Math.floor(Date.now() / 1000)
    open.value = false
    code.value = ''
    toast(`管理模式已开启（${Math.max(1, Math.round((exp - now.value) / 60))} 分钟）`)
  } catch (e) {
    err.value = errorText(e)
  } finally {
    busy.value = false
  }
}

const box = ref<HTMLElement | null>(null)
const { close } = useModal(() => open.value, box, () => { open.value = false })

function onRequired() { void ask() }
onMounted(() => {
  timer = setInterval(() => { now.value = Math.floor(Date.now() / 1000) }, 1000)
  window.addEventListener('panel:elevation-required', onRequired)
})
onUnmounted(() => {
  if (timer !== undefined) clearInterval(timer)
  window.removeEventListener('panel:elevation-required', onRequired)
})
</script>

<template>
  <div v-if="canElevate" class="mode-wrap">
    <button class="mode-chip" :class="{ on: elevated }" type="button"
      :title="elevated ? '管理模式生效中，点击可重新验证' : '输入动态口令，开启 15 分钟管理模式'"
      @click="ask">
      <Icon name="shield" :size="14" />
      <span>{{ elevated ? `管理模式 ${clock}` : '管理模式' }}</span>
    </button>

    <Teleport to="body">
      <div v-if="open" class="mask" @click.self="close">
        <div ref="box" class="modal stack" role="dialog" aria-modal="true" aria-label="管理模式">
          <div class="modal-head">
            <h3 class="modal-title">管理模式</h3>
            <button class="modal-close" type="button" aria-label="关闭" @click="close">
              <Icon name="close" :size="16" />
            </button>
          </div>
          <p class="modal-lead">重新输入动态口令，开启 15 分钟高权限会话。</p>
          <form @submit.prevent="submit">
            <label class="blk">
              <span>动态口令</span>
              <input v-model="code" type="text" inputmode="numeric" autocomplete="one-time-code"
                maxlength="6" placeholder="6 位动态口令" :disabled="busy" />
            </label>
            <p v-if="err" class="err-bar" role="alert">
              <Icon name="alert" :size="15" class="ic" /><span>{{ err }}</span>
            </p>
            <div class="modal-actions">
              <button class="btn-ghost" type="button" :disabled="busy" @click="close">取消</button>
              <button class="btn-primary btn-sm" type="submit" :disabled="busy || !code.trim()">
                {{ busy ? '验证中…' : '进入管理模式' }}
              </button>
            </div>
          </form>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.mode-wrap { display: inline-flex; align-items: center; }
.mode-chip {
  display: inline-flex; align-items: center; gap: 5px;
  height: 30px; padding: 0 10px; border-radius: 999px;
  border: 1px solid var(--c-border); background: transparent;
  color: var(--c-text-mute); font-size: var(--fs-12);
  cursor: pointer; white-space: nowrap;
}
.mode-chip:hover:not(:disabled) { border-color: var(--c-border-strong); }
.mode-chip.on {
  color: var(--c-text); border-color: var(--c-primary);
  background: var(--c-primary-soft);
}
.blk { display: flex; flex-direction: column; gap: 6px; }
</style>
