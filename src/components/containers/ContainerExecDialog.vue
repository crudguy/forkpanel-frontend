<script setup lang="ts">
/**
 * 容器内交互式终端（`docker exec -i -t <容器> <shell>`）。
 *
 * 与「内置终端」共用同一条后端 PTY 管线（协议见
 * `backend/crates/panel-api/src/routes/terminal.rs`：二进制帧 = PTY 字节，
 * 文本帧 = ready / exit / notice / resize），配色与 WS 地址来自
 * `composables/terminalTheme.ts`（单一来源，避免两个终端两种底色）。
 *
 * 与 TerminalView 的四点**刻意差异**：
 * 1. 单会话、无页签——从容器行点开，关掉即断开；
 * 2. **Esc 不关闭弹窗**：Esc 是终端里最常用的按键（vim / less / less 翻页都要它），
 *    绑成"关闭"会让用户按一下退不出编辑器。关闭走右上角 ✕ / 点遮罩 / 「断开」三条；
 * 3. xterm 动态 `import()`——终端库 312KB，不该随容器页首屏加载；
 * 4. 打开前先判 `system.manage` 权限：后端 WS 升级失败时浏览器**拿不到响应体**
 *    （只有 1006），前端预判才能给出可执行提示。
 *    ⚠ **不判二次提权**（2026-12-03 拍板）：终端只按 system.manage 放行，
 *      未绑 MFA 的账号也能进——否则运维入口会被锁死在一台手机后面。
 *
 * 安全：真正的准入在后端（SYSTEM_MANAGE + 只读拒绝 + 同源 + 并发上限），
 * 这里的判断只是 UX，绕过它也不会拿到会话。
 */
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import { useAuthStore } from '@/stores/auth'
import { API } from '@/api/endpoints'
import { XTERM_FONT_FAMILY, termTheme, wsUrlFor, xtermDocument } from '@/composables/terminalTheme'
import '@xterm/xterm/css/xterm.css'

const props = defineProps<{
  open: boolean
  containerId: string
  containerName: string
}>()
const emit = defineEmits<{ close: [] }>()

const auth = useAuthStore()
const host = ref<HTMLElement | null>(null)
const errMsg = ref('')
const phase = ref<'idle' | 'connecting' | 'ready' | 'closed'>('idle')
const shell = ref('')

/** 非响应式持有：xterm / WebSocket / ResizeObserver 放进 ref 会被深度代理
 *  （xterm 内部持有 DOM 与定时器，代理后行为不可预期，TerminalView 也有同样注释）。 */
let term: import('@xterm/xterm').Terminal | null = null
let fit: import('@xterm/addon-fit').FitAddon | null = null
let sock: WebSocket | null = null
let ro: ResizeObserver | null = null
/** boot 代次：每次 teardown/boot 递增。await 动态 import 期间若弹窗被关或快速重开，
 *  旧 boot 醒来后发现自己已过期就直接退出，不能继续创建第二个 Terminal/WS 覆盖引用。 */
let bootSeq = 0

const statusText = computed(() => {
  if (errMsg.value) return '未连接'
  if (phase.value === 'connecting') return '连接中…'
  if (phase.value === 'ready') return shell.value ? `已连接 · ${shell.value}` : '已连接'
  if (phase.value === 'closed') return '已断开'
  return ''
})

function sendResize() {
  if (sock && sock.readyState === WebSocket.OPEN && term) {
    sock.send(JSON.stringify({ t: 'resize', cols: term.cols, rows: term.rows }))
  }
}

function teardown() {
  bootSeq++
  if (sock) {
    // 先解绑回调：teardown 里的 close 不应再触发"连接失败"提示
    sock.onmessage = null; sock.onclose = null; sock.onerror = null
    try { sock.close() } catch { /* 已关闭 */ }
    sock = null
  }
  ro?.disconnect(); ro = null
  term?.dispose(); term = null
  fit = null
  phase.value = 'idle'
  shell.value = ''
}

async function boot() {
  teardown()
  const gen = bootSeq
  errMsg.value = ''

  // 与 TerminalView 同口径的前置判断（后端仍会独立校验，这里只为给出好文案）
  if (!auth.can('system.manage')) {
    errMsg.value = '进入容器需要 system.manage 权限（容器内是 root，等同宿主级操作）'
    return
  }

  phase.value = 'connecting'
  await nextTick()
  if (gen !== bootSeq || !props.open) return
  if (!host.value) { phase.value = 'closed'; return }

  // 动态加载终端库：容器页首屏不背这 312KB
  const [{ Terminal }, { FitAddon }] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
  ])
  // await 期间弹窗可能已被关掉/重新打开（新 boot 已递增代次）——过期实例必须直接退出，
  // 否则会创建第二个 Terminal/WS 覆盖模块级引用，旧连接失去引用无法清理（泄漏 PTY 名额）。
  if (gen !== bootSeq || !props.open) return

  const t = new Terminal({
    fontFamily: XTERM_FONT_FAMILY,
    fontSize: 13,
    cursorBlink: true,
    theme: termTheme(),
    // 严格 CSP 下 xterm 动态注入的 <style> 需带本次 nonce，否则光标/ANSI 颜色失效。
    documentOverride: xtermDocument(),
  })
  const f = new FitAddon()
  t.loadAddon(f)
  t.open(host.value)
  f.fit()
  t.onData((d) => {
    if (sock && sock.readyState === WebSocket.OPEN) sock.send(new TextEncoder().encode(d))
  })
  t.onResize(sendResize)
  term = t; fit = f

  // 尺寸随弹窗变化：fit 之后 xterm 自己会触发 onResize → 发 resize 帧给 PTY
  ro = new ResizeObserver(() => { fit?.fit() })
  ro.observe(host.value)

  let ws: WebSocket
  try {
    // id 编码统一收口在 API.containers.exec 内（与 limits/remark 同口径），此处勿重复编码
    ws = new WebSocket(wsUrlFor(API.containers.exec(props.containerId)))
  } catch {
    errMsg.value = '无法建立终端连接'
    phase.value = 'closed'
    return
  }
  ws.binaryType = 'arraybuffer'
  sock = ws
  const self = ws

  ws.onopen = () => {
    // 后端 PTY 固定以 80×24 启动，而 boot() 里的 f.fit() 早于 WS 创建、那次
    // onResize 已被丢弃；这里补推一次真实尺寸，否则容器内 shell 按 80 列折行、
    // xterm 按另一套列数画，长命令会挤叠错位。
    sendResize()
  }
  ws.onmessage = (ev: MessageEvent) => {
    if (typeof ev.data === 'string') {
      try {
        const m = JSON.parse(ev.data) as { t?: string; shell?: string; code?: number; msg?: string }
        if (m.t === 'ready') { phase.value = 'ready'; shell.value = m.shell ?? '' }
        else if (m.t === 'notice' && m.msg) { errMsg.value = m.msg }
        else if (m.t === 'exit') {
          phase.value = 'closed'
          if (m.code) errMsg.value = `容器内 shell 已退出（code ${m.code}）`
        }
      } catch { /* 非 JSON 控制帧忽略 */ }
      return
    }
    term?.write(new Uint8Array(ev.data as ArrayBuffer))
  }
  ws.onclose = () => {
    if (sock !== self) return          // 旧连接收尾，忽略
    if (phase.value === 'ready') { phase.value = 'closed' }
    else if (phase.value === 'connecting') {
      // 升级被拒（403/501/503）时浏览器只给 1006，拿不到后端文案：
      // 这里给可操作的方向，而不是一句"连接失败"。
      phase.value = 'closed'
      errMsg.value = '连接被拒绝：请确认具备 system.manage 权限、面板终端能力可用，且容器正在运行'
    }
  }
  ws.onerror = () => { /* 由 onclose 统一提示，避免两处文案打架 */ }
}

function close() {
  teardown()
  emit('close')
}

watch(() => props.open, (v) => { if (v) void boot(); else teardown() })

onBeforeUnmount(teardown)
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="mask" @click.self="close">
      <div class="modal term-modal" role="dialog" aria-modal="true" aria-label="容器终端">
        <div class="modal-head">
          <h3 class="modal-title">容器终端 · <span class="mono">{{ containerName }}</span></h3>
          <span class="term-status" :class="{ ok: phase === 'ready', bad: !!errMsg }">{{ statusText }}</span>
          <button class="modal-close" type="button" aria-label="关闭" @click="close">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <p v-if="errMsg" class="err-bar" role="alert">
          <Icon name="alert" :size="15" class="ic" /><span>{{ errMsg }}</span>
        </p>
        <div ref="host" class="term-host">
          <!-- 没有会话时终端区是一整块深色空板，容易让人以为"坏了"，这里给一句状态说明。
               会话建立后 phase 立刻离开 idle，占位自然消失（xterm 自己往 host 里插画布）。 -->
          <div v-if="phase === 'idle'" class="term-placeholder">
            {{ errMsg ? '尚未建立会话' : '正在准备终端…' }}
          </div>
        </div>
        <div class="modal-foot">
          <div class="modal-actions term-actions">
            <!-- 静态说明收进气泡（挂在「断开」按钮旁，逐字保留原文） -->
            <HintTip class="term-hint"
              text="Esc 会发送给容器内程序；关闭请点右上角、遮罩或下方按钮"
              label="终端操作说明" />
            <button class="btn-ghost" @click="close">断开</button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* 派生式样：宽度/高度是终端的硬需求（620px 的 .modal.wide 放不下 80 列），
   圆角/阴影/底色仍取公共 .modal，不另造一套。 */
.term-modal {
  width: min(980px, 96vw);
  height: min(620px, 86vh);
}
.term-status { font-size: var(--fs-12); color: var(--c-text-dim); margin-left: auto; }
.term-status.ok { color: var(--c-ok); }
.term-status.bad { color: var(--c-danger); }
/* 终端画布必须有自己的高度：xterm 以容器尺寸算行数，flex:1 + min-height:0
   才能让它在弹窗里既撑满剩余空间、又允许被压缩（否则矮窗口下溢出到操作条）。 */
.term-host {
  flex: 1 1 auto; min-height: 160px; overflow: hidden;
  background: var(--term-bg); border-radius: var(--radius-xs);
  padding: 6px 8px;
}
.term-placeholder {
  display: flex; align-items: center; justify-content: center;
  height: 100%; font-size: var(--fs-13); color: var(--c-text-dim);
}
.term-actions { align-items: center; }
/* 说明气泡靠左（margin-right:auto），「断开」按钮仍靠右 */
.term-hint { margin-right: auto; }
</style>
