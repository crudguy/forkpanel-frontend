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
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { errorText } from '@/api/client'
import { toast } from '@/composables/useToast'
import { useModal } from '@/composables/useModal'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import { useRouter } from 'vue-router'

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
/**
 * 入口的**可见性只看权限**；MFA 绑定状态只决定「能不能立刻提权」。
 *
 * ⚠ 此前未绑 MFA 就把整个入口隐藏，后果是：终端页 / 容器终端报错说
 * 「请先点击顶栏『管理模式』输入动态口令」，而顶栏**根本没有这个按钮**
 * （未绑 MFA 的账号就这么被卡死在一条指向不存在入口的提示上）。
 * 现在入口常驻：未绑时置灰提示，点一下直接引导去绑定。
 */
const canElevate = computed(() => auth.can('system.manage') || auth.can('security.manage'))
const mfaReady = computed(() => !!auth.me?.mfa_enabled)

const router = useRouter()

/** 入口点击：未绑 MFA → 引导去「安全 → 账号安全」绑定；已绑 → 弹口令框。 */
function onChipClick() {
  if (!mfaReady.value) {
    toast('需先在「安全 → 账号安全」绑定两步验证（TOTP）')
    void router.push({ path: '/firewall/baseline', query: { focus: 'mfa' } }).catch(() => {})
    return
  }
  ask()
}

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

function startTimer() {
  if (timer !== undefined) return
  timer = setInterval(() => {
    now.value = Math.floor(Date.now() / 1000)
    if (until.value <= now.value) stopTimer()
  }, 1000)
}
function stopTimer() {
  if (timer !== undefined) { clearInterval(timer); timer = undefined }
}
function onRequired() { void ask() }
// 只有提权生效期间才需要 1Hz 倒计时；此前是所有页面常驻每秒刷新一次 now，
// 未开启管理模式时 remaining 恒 0，纯属无意义重算。
watch(until, (v) => {
  if (v > Math.floor(Date.now() / 1000)) startTimer()
  else stopTimer()
}, { immediate: true })
onMounted(() => {
  window.addEventListener('panel:elevation-required', onRequired)
})
onUnmounted(() => {
  stopTimer()
  window.removeEventListener('panel:elevation-required', onRequired)
})
</script>

<template>
  <div v-if="canElevate" class="mode-wrap">
    <button class="mode-chip" :class="{ on: elevated, off: !mfaReady }" type="button"
      :title="!mfaReady
        ? '需先在「安全 → 账号安全」绑定两步验证（TOTP），才能开启管理模式'
        : (elevated ? '管理模式生效中，点击可重新验证' : '输入动态口令，开启 15 分钟管理模式')"
      @click="onChipClick">
      <Icon name="shield" :size="14" />
      <span>{{ elevated ? `管理模式 ${clock}` : '管理模式' }}</span>
    </button>

    <Teleport to="body">
      <div v-if="open" class="mask" @click.self="close">
        <div ref="box" class="modal stack" role="dialog" aria-modal="true" aria-label="管理模式">
          <div class="modal-head">
            <h3 class="modal-title">
              管理模式
              <!-- 顶部整段说明收进标题旁的宽气泡（逐字保留原文） -->
              <HintTip wide label="管理模式说明">重新输入动态口令，开启 15 分钟高权限会话。</HintTip>
            </h3>
            <button class="modal-close" type="button" aria-label="关闭" @click="close">
              <Icon name="close" :size="16" />
            </button>
          </div>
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
.mode-chip.off {
  /* 未绑 MFA：置灰 + 虚线边，表示"入口在、但还不能用"——隐藏它会让别处的提示
     指向空气（历史 bug）。仍可点击：点了给出绑定引导并跳转。 */
  opacity: .62; border-style: dashed;
}
.mode-chip.on {
  color: var(--c-text); border-color: var(--c-primary);
  background: var(--c-primary-soft);
}
.blk { display: flex; flex-direction: column; gap: 6px; }
</style>
