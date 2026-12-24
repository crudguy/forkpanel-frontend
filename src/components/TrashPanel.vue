<script setup lang="ts">
/**
 * 回收站面板。
 *
 * 与「文件管理」的分工：这里只做两件事——**恢复**与**彻底删除**。
 * - 恢复绝不覆盖同名文件（后端会拒绝，前端如实展示原因）；
 * - 彻底删除（单条与清空）都要过二次确认：回收站是误删的最后一道防线，
 *   不能让它被"顺手清空"。确认框走全站 ConfirmDialog（手输确认词 + 失败就地显示），
 *   不再把确认条沉在长列表底部（面板 max-height:82vh 内滚，长列表要滚到底才看得到）。
 */
import { ref, onMounted } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import EmptyState from '@/components/EmptyState.vue'
import Icon from '@/components/Icon.vue'
import { fmtDateTime, fmtSize } from '@/api/types'
import { toast } from '@/composables/useToast'
import { useModal } from '@/composables/useModal'

const emit = defineEmits<{ (e: 'close'): void; (e: 'changed'): void }>()

interface TrashEntry {
  id: string
  original_path: string
  name: string
  deleted_at: number
  kind: 'file' | 'dir'
  size_bytes: number
}

const items = ref<TrashEntry[]>([])
const loading = ref(false)
const busy = ref('')
const error = ref('')
const confirmPurge = ref<TrashEntry | null>(null)
const confirmAll = ref(false)
/** 彻底删除失败原因：就地显示在确认框内（页面级 error 会被遮罩挡住） */
const confirmErr = ref('')

async function load() {
  loading.value = true; error.value = ''
  try {
    const r = await api.get<{ items: TrashEntry[] }>(API.files.trash())
    items.value = r.items
  } catch (e) { error.value = errorText(e); items.value = [] }
  finally { loading.value = false }
}

async function restore(t: TrashEntry) {
  busy.value = t.id; error.value = ''
  try {
    await api.post(API.files.trashRestore(), { id: t.id })
    toast(`已恢复到 ${t.original_path}`)
    await load(); emit('changed')
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = '' }
}

function askPurge(t: TrashEntry) {
  confirmErr.value = ''
  confirmPurge.value = t
}
function askPurgeAll() {
  confirmErr.value = ''
  confirmAll.value = true
}
function cancelPurge() {
  confirmErr.value = ''
  confirmPurge.value = null
  confirmAll.value = false
}

async function purge(t: TrashEntry) {
  busy.value = t.id; confirmErr.value = ''
  try {
    await api.post(API.files.trashPurge(), { id: t.id })
    toast(`已彻底删除 ${t.name}`)
    confirmPurge.value = null
    await load(); emit('changed')
  } catch (e) { confirmErr.value = errorText(e) }
  finally { busy.value = '' }
}
function doPurge() {
  if (confirmPurge.value) void purge(confirmPurge.value)
}

async function purgeAll() {
  busy.value = '*'; confirmErr.value = ''
  try {
    const r = await api.post<{ purged: number }>(API.files.trashPurge(), {})
    toast(`已清空回收站（${r.purged} 项）`)
    confirmAll.value = false
    await load(); emit('changed')
  } catch (e) { confirmErr.value = errorText(e) }
  finally { busy.value = '' }
}


// Esc 关闭 + Tab 焦点陷阱 + 打开聚焦 + 关闭后焦点返还（此前本面板三者皆无）。
// X / 点遮罩 / Esc 统一走 modalClose。
// ⚠️ 本面板**没有 open prop**——由父组件 v-if 控制挂载，故传 () => true
//    （useModal 用 immediate watch 处理"挂载即打开"）。
const box = ref<HTMLElement | null>(null)
const { close: modalClose } = useModal(() => true, box, () => emit('close'))

onMounted(load)
</script>

<template>
  <!-- 二级浮层（可从一级弹窗内再展开）→ .level-2；遮罩外观统一取公共 .mask -->
  <div class="mask level-2" @click.self="modalClose">
    <div ref="box" class="trash-panel">
      <div class="modal-head">
        <Icon name="trash" :size="16" />
        <span class="modal-title">回收站</span>
        <span class="spacer" />
        <button class="btn-ghost btn-sm" :disabled="!items.length || busy === '*'" @click="askPurgeAll">清空</button>
        <!-- 关闭只留右上角 X（与全站弹窗一致）；「关闭」文字按钮与它重复 -->
        <button class="modal-close" type="button" aria-label="关闭" @click="modalClose">
          <Icon name="close" :size="16" />
        </button>
      </div>
      <!-- 面板级错误统一 .err-bar（此前是纯红字 .err，与弹窗错误条不一致） -->
      <p v-if="error" class="err-bar" role="alert">{{ error }}</p>
      <div v-if="loading" class="muted">加载中…</div>
      <EmptyState v-else-if="!items.length" title="回收站为空" />
      <ul v-else class="tp-list">
        <li v-for="t in items" :key="t.id">
          <div class="tp-main">
            <!-- 长文件名会被 ellipsis 截断，配 title 才能悬停看全名（同 ServiceView pkg-name） -->
            <span class="tp-name" :title="t.name">{{ t.name }}</span>
            <span class="tp-kind">{{ t.kind === 'dir' ? '目录' : fmtSize(t.size_bytes) }}</span>
            <span class="tp-path" :title="t.original_path">{{ t.original_path }}</span>
            <span class="tp-time">{{ fmtDateTime(t.deleted_at) }}</span>
          </div>
          <div class="tp-acts">
            <button class="btn-ghost btn-sm" :disabled="busy === t.id" @click="restore(t)">恢复</button>
            <button class="btn-ghost btn-sm danger" :disabled="busy === t.id" @click="askPurge(t)">彻底删除</button>
          </div>
        </li>
      </ul>
    </div>
  </div>

  <!-- 回收站本身是 .level-2 浮层 ⇒ 嵌套确认框必传 level2，否则同级 z-index 会被面板盖住 -->
  <ConfirmDialog
    :open="!!confirmPurge"
    level2
    danger
    title="彻底删除"
    :detail="confirmPurge ? `彻底删除「${confirmPurge.name}」（原位置 ${confirmPurge.original_path}）？此操作不可恢复。` : ''"
    confirm-word="删除"
    @confirm="doPurge"
    @cancel="cancelPurge"
  >
    <p v-if="confirmErr" class="err-bar form-msg tp-confirm-err" role="alert">{{ confirmErr }}</p>
  </ConfirmDialog>
  <ConfirmDialog
    :open="confirmAll"
    level2
    danger
    title="清空回收站"
    :detail="`共 ${items.length} 项，将全部彻底删除且不可恢复。`"
    confirm-word="清空"
    @confirm="purgeAll"
    @cancel="cancelPurge"
  >
    <p v-if="confirmErr" class="err-bar form-msg tp-confirm-err" role="alert">{{ confirmErr }}</p>
  </ConfirmDialog>
</template>

<style scoped>
/* 遮罩（.mask.level-2）与标题行 / 关闭按钮统一取 main.css；这里只留面板自身尺寸，
   并通过 --modal-py/--modal-px 告诉公共 .modal-head 本面板的内边距是多少。 */
.trash-panel {
  --modal-py: 16px;
  --modal-px: 18px;
  width: min(760px, 100%); max-height: 82vh; overflow: auto;
  background: var(--c-surface-2); border: 1px solid var(--c-border);
  border-radius: var(--radius-lg); padding: var(--modal-py) var(--modal-px);
  display: flex; flex-direction: column;
}
.tp-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.tp-list > li {
  display: flex; align-items: center; gap: 10px;
  border: 1px solid var(--c-border); border-radius: var(--radius-xs); padding: 9px 11px;
}
.tp-main { flex: 1; min-width: 0; display: grid; grid-template-columns: auto auto; gap: 2px 10px; }
.tp-name { font-weight: 600; font-size: var(--fs-13-5); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tp-kind { font-size: var(--fs-12); color: var(--c-text-mute); }
.tp-path {
  grid-column: 1 / -1; font-size: var(--fs-12); color: var(--c-text-mute);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tp-time { grid-column: 1 / -1; font-size: var(--fs-12); color: var(--c-text-mute); }
.tp-acts { display: flex; gap: 6px; flex: 0 0 auto; }
.tp-acts .danger { color: var(--c-danger); }
/* 确认框 slot 里的错误条：去掉 .err-bar 的默认下边距（.modal-extra 自带内边距） */
.tp-confirm-err { margin: 0; }
</style>
