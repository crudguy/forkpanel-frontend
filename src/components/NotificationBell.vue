<script setup lang="ts">
/**
 * 顶栏铃铛 + 通知预览面板（disclosure）。
 *
 * 为什么主入口是弹窗而不是整页：
 * - 通知页没有自己的「工作内容」——真正的处置都在备份页 / WAF 页，它只是中转；
 * - 顶栏跳转 = 离开当前工作，而项目没有 keep-alive，终端页在 onUnmounted 关闭
 *   WebSocket（TerminalView.vue），只为看一眼通知就把会话丢掉；
 * - 通知量级低（备份按天去重、WAF 每站每 5min 窗口至多一条），正常态 0~3 条，
 *   弹窗装得下；整页在无通知时就是一个空房间。
 *
 * 完整列表 / 翻历史 / 删除仍在 /notifications，这里只做「最近 5 条 + 全部已读」。
 * 纪律：弹窗不承载分页与删除——那会把它做成第二个页面，反而更难用。
 *
 * 形态是 disclosure（不是 menu）：触发器 aria-expanded + aria-controls，面板
 * role="group" + aria-label，与顶栏用户菜单同一套 ARIA 契约
 * （脚本守卫 check-popup-aria.mjs 钉死）。面板必须 Teleport 到 body：
 * 顶栏的 backdrop-filter 会成为 position:fixed 的包含块，留在顶栏里的遮罩
 * 只覆盖那一条、点内容区关不掉。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { fmtDateTime, notifLevelLabel } from '@/api/types'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { notifSourceLabel, notifSourceRoute } from '@/composables/notifPresentation'
import { toast } from '@/composables/useToast'

interface NotificationItem {
  id: number
  ts: number
  level: string
  source: string
  title: string
  body: string | null
  read: boolean
}

/** 弹窗只放最近 5 条：再多就需要滚动与分页，那是页面的事。 */
const PREVIEW_LIMIT = 5

const auth = useAuthStore()
const router = useRouter()
const notifications = useNotificationsStore()
const unread = computed(() => notifications.unread)
// 「标记已读 / 全部已读」是写操作：只读角色不能清掉别人的未读（与通知页同判据）。
const canAck = computed(() => auth.can('notification.manage'))

const open = ref(false)
const btnRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
// fixed 定位：面板已 Teleport 到 body、脱离触发按钮的 absolute 锚点，
// 坐标按按钮实测下发（同用户菜单，见 MainLayout.placeUserMenu）。
const pos = ref({ top: '0px', left: '0px' })
const items = ref<NotificationItem[]>([])
const loading = ref(false)
const error = ref('')
const actingId = ref<number | null>(null)

/** 未读在前，其次按时间倒序：弹窗只显示 5 条，未读被挤掉就失去了「待办」的意义。 */
const sorted = computed(() =>
  [...items.value].sort((a, b) => Number(a.read) - Number(b.read) || b.ts - a.ts),
)

let seq = 0

function place() {
  const r = btnRef.value?.getBoundingClientRect()
  if (!r) return
  const vw = document.documentElement.clientWidth
  // 面板宽度与 CSS 的 min(360px, 100vw - 20px) 同口径。用 left 定位而不是 right：
  // 窄屏（375px）下铃铛右侧还有用户菜单，右对齐会把左边缘推到视口外（实测 -77px），
  // 而 right 偏移无法夹紧左边缘（CSS max-width 限制的是宽度，不是位置）。
  const width = Math.min(360, vw - 20)
  // 默认右对齐按钮，但整体夹在 [10, vw - width - 10] 之间
  const left = Math.max(10, Math.min(r.right - width, vw - width - 10))
  pos.value = {
    top: `${Math.round(r.bottom + 6)}px`,
    left: `${Math.round(left)}px`,
  }
}

async function load() {
  const my = ++seq
  loading.value = true
  error.value = ''
  try {
    const page = (await api.get<NotificationItem[]>(API.notifications.list(), {
      params: { limit: PREVIEW_LIMIT },
    })) ?? []
    // 快速开合时旧请求可能晚于新请求返回：只认最后一次，避免旧列表盖掉新结果。
    if (my !== seq) return
    items.value = page
    void notifications.refresh()
  } catch (e) {
    if (my === seq) error.value = errorText(e)
  } finally {
    if (my === seq) loading.value = false
  }
}

function openPanel() {
  if (open.value) return
  place()
  open.value = true
  void load()
  // 焦点进面板：Esc 才会落到面板上（挂在触发钮上时焦点进来就按不到了）
  void nextTick(() => panelRef.value?.focus({ preventScroll: true }))
}

/**
 * 关闭的唯一路径（遮罩 / Esc / 跳转 / 滚动都走它）。
 * `restoreFocus=false` 用于「主动导航离开」的场景：此时把焦点抢回铃铛
 * 会盖掉路由切换后的焦点落点。
 */
function close(restoreFocus = true) {
  if (!open.value) return
  open.value = false
  error.value = ''
  if (restoreFocus) btnRef.value?.focus({ preventScroll: true })
}

function onEsc() { close() }

async function markRead(n: NotificationItem) {
  if (n.read || actingId.value === n.id) return
  actingId.value = n.id
  try {
    await api.post(API.notifications.markRead(n.id))
    n.read = true
    // 乐观更新共享未读数：顶栏徽标同一帧减一，再向后端对账
    notifications.setUnread(unread.value - 1)
    void notifications.refresh()
  } catch (e) {
    // 点击条目会先关面板再跳转，错误只能走 toast——写进已关闭的面板等于没提示
    toast(`标记已读失败：${errorText(e)}`, 'err')
  } finally { actingId.value = null }
}

async function readAll() {
  if (!canAck.value) return
  try {
    await api.post(API.notifications.readAll())
    for (const n of items.value) n.read = true
    notifications.setUnread(0)
    void notifications.refresh()
    toast('已全部标记为已读')
  } catch (e) {
    toast(`操作失败：${errorText(e)}`, 'err')
  }
}

/** 点条目：有来源页就跳过去处理，未读顺便标记已读。 */
function onItemClick(n: NotificationItem) {
  const to = notifSourceRoute(n.source)
  if (!n.read && canAck.value) void markRead(n)
  if (to) {
    close(false)
    void router.push(to)
  }
}

function onWinResize() { if (open.value) place() }
/** 页面/容器滚动会让面板脱离锚点：直接收起（面板内滚动不算）。 */
function onDocScroll(e: Event) {
  if (!open.value) return
  const t = e.target as Node | null
  if (t && panelRef.value?.contains(t)) return
  close(false)
}

onMounted(() => {
  window.addEventListener('resize', onWinResize)
  window.addEventListener('scroll', onDocScroll, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', onWinResize)
  window.removeEventListener('scroll', onDocScroll, true)
})
</script>

<template>
  <button
    ref="btnRef"
    type="button" class="btn-icon ghost bell"
    :aria-expanded="open" aria-controls="notification-popover"
    :aria-label="unread ? `通知，${unread} 条未读` : '通知'"
    :title="unread ? `未读通知 ${unread} 条` : '通知'"
    @click="open ? close() : openPanel()"
    @keydown.escape="onEsc"
  >
    <Icon name="bell" :size="18" />
    <!-- 徽标只做视觉提示：数字不能成为按钮的可访问名，否则 AX 名字只剩 "1" -->
    <span v-if="unread" class="badge-dot" aria-hidden="true">{{ unread > 99 ? '99+' : unread }}</span>
  </button>

  <Teleport to="body">
    <div v-if="open" class="np-backdrop" aria-hidden="true" @click="close()" />
    <div
      v-if="open" id="notification-popover" ref="panelRef" class="np" :style="pos"
      role="group" aria-label="通知" tabindex="-1" @keydown.escape="onEsc"
    >
      <div class="np-head">
        <strong>通知</strong>
        <span v-if="unread" class="np-count">未读 {{ unread }}</span>
        <!-- 用 path 而不是 name：面板不依赖路由表注册细节，测试与生产同一条路径 -->
        <RouterLink to="/notifications" class="np-all" @click="close(false)">查看全部</RouterLink>
      </div>

      <p v-if="error" class="np-err">{{ error }}</p>
      <p v-else-if="loading && !items.length" class="np-empty">加载中…</p>
      <p v-else-if="!items.length" class="np-empty">暂无需要处置的事件</p>
      <ul v-else class="np-list">
        <li v-for="n in sorted" :key="n.id" :class="['np-item', 'lv-' + n.level, { read: n.read }]">
          <button type="button" class="np-btn" :disabled="actingId === n.id" @click="onItemClick(n)">
            <span class="np-title">{{ n.title }}</span>
            <span class="np-meta">
              <span>{{ notifSourceLabel(n.source) }}</span>
              <span>{{ notifLevelLabel(n.level) }}</span>
              <span class="np-time">{{ fmtDateTime(n.ts) }}</span>
            </span>
          </button>
        </li>
      </ul>

      <div class="np-foot">
        <button
          class="btn-ghost btn-sm"
          :disabled="!canAck || !unread"
          :title="canAck ? '' : '无 notification.manage 权限'"
          @click="readAll"
        >全部已读</button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.bell { position: relative; color: var(--c-text-dim); }
.bell:hover, .bell[aria-expanded='true'] { color: var(--c-text); }
.badge-dot { position: absolute; top: -6px; right: -6px; min-width: 17px; height: 17px;
             /* 实底+白字：必须用 --c-danger-fill（暗色 #dc2626 对白 4.83:1）。
                --c-danger 是**文字色**档（暗色 #f87171），拿来做底时白字只有 2.77:1。 */
             padding: 0 4px; border-radius: 999px; background: var(--c-danger-fill); color: var(--c-on-accent);
             font-size: var(--fs-12); line-height: 17px; text-align: center; font-weight: 500;
             box-shadow: 0 0 0 2px var(--c-surface); }

/* 遮罩 40 / 面板 41：与用户菜单同层（main.css 层级总表） */
.np-backdrop { position: fixed; inset: 0; z-index: 40; }
.np {
  position: fixed; z-index: 41;
  width: 360px; max-width: calc(100vw - 20px);
  max-height: calc(100vh - 88px);
  display: flex; flex-direction: column;
  background: var(--c-surface-2); border: 1px solid var(--c-border-strong);
  border-radius: var(--radius-md); box-shadow: var(--shadow-lg);
  overflow: hidden;
}
.np:focus { outline: none; }
.np-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px;
           border-bottom: 1px solid var(--c-border); }
.np-head strong { font-size: var(--fs-13-5); font-weight: 600; }
.np-count { font-size: var(--fs-12); color: var(--c-text-dim); }
.np-all { margin-left: auto; font-size: var(--fs-12); color: var(--c-primary); text-decoration: none; }
.np-all:hover { text-decoration: underline; }
.np-list { list-style: none; margin: 0; padding: 6px; overflow-y: auto; flex: 1; }
/* 级别用 `lv-` 前缀：裸用 level 会被 main.css 的全局工具类 `.warn` 命中，
   把整行文字（含标题）染成琥珀色。与通知页同一处置。 */
.np-item { border-left: 3px solid var(--c-border-strong); border-radius: var(--radius-xs); }
.np-item + .np-item { margin-top: 4px; }
.np-item.lv-crit { border-left-color: var(--c-danger); }
.np-item.lv-warn { border-left-color: var(--c-warn); }
.np-item.lv-info { border-left-color: var(--c-cyan); }
.np-item.read { border-left-color: var(--c-border); }
.np-btn { display: block; width: 100%; text-align: left; padding: 8px 9px;
          border: none; background: transparent; color: inherit; font: inherit;
          cursor: pointer; border-radius: var(--radius-xs); }
.np-btn:hover:not(:disabled) { background: var(--c-hover); }
.np-btn:disabled { cursor: progress; }
.np-title { display: block; font-size: var(--fs-13); line-height: 1.45; overflow-wrap: anywhere; }
.np-item.read .np-title { color: var(--c-text-dim); }
.np-meta { display: flex; align-items: center; gap: 6px; margin-top: 3px;
           font-size: var(--fs-12); color: var(--c-text-dim); }
.np-time { margin-left: auto; }
.np-empty { margin: 0; padding: 22px 12px; text-align: center;
            font-size: var(--fs-13); color: var(--c-text-dim); }
.np-err { margin: 10px 12px; font-size: var(--fs-12); color: var(--c-danger); }
.np-foot { display: flex; justify-content: flex-end; padding: 8px 10px;
           border-top: 1px solid var(--c-border); }
</style>
