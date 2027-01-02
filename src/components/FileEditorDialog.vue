<script setup lang="ts">
/**
 * 文件在线编辑弹窗：多标签 + 最大化/还原/最小化 + 保存/复制/剪切/粘贴。
 *
 * 布局：头（标签栏 + 窗口按钮）→ 工具栏 → 提示条 → LinedTextarea（吃满剩余高度）。
 * 编辑区自身滚动，低分辨率下拿不到保存按钮的问题已由固定头尾解决；打开/换标签
 * 时把滚动与光标归位到顶部（LinedTextarea.resetView），否则焦点会把光标滚到文末。
 *
 * 最小化不是关闭：标签会话保留（状态在 useFileEditor），最小化后双击其他文件
 * 会追加标签并恢复窗口；最小化条固定在视口底部，点标签直接恢复对应文件。
 *
 * 关闭有未保存修改的标签/窗口先弹确认（ConfirmDialog level2，压在本弹窗之上）。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useModal } from '@/composables/useModal'
import LinedTextarea from '@/components/LinedTextarea.vue'
import Icon from '@/components/Icon.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { copyText } from '@/composables/useFileClipboard'
import { toast } from '@/composables/useToast'
import type { FileEditState } from '@/composables/useFileEditor'

const props = defineProps<{
  tabs: FileEditState[]
  editing: FileEditState | null
  canWrite: boolean
  editError?: string
  minimized: boolean
  maximized: boolean
}>()

const emit = defineEmits<{
  (e: 'save'): void
  (e: 'activate', id: string): void
  (e: 'close-tab', id: string): void
  (e: 'close-all'): void
  (e: 'minimize'): void
  (e: 'restore'): void
  (e: 'toggle-max'): void
}>()

function isDirty(t: FileEditState) { return t.content !== t.original }

const dirtyCount = computed(() => props.tabs.filter(isDirty).length)
type ConfirmState = { kind: 'tab'; id: string; name: string } | { kind: 'all'; count: number }
const confirm = ref<ConfirmState | null>(null)
const confirmTitle = computed(() => confirm.value?.kind === 'all' ? '关闭编辑器' : '关闭未保存的文件')
const confirmDetail = computed(() => {
  const c = confirm.value
  if (!c) return ''
  return c.kind === 'all'
    ? `有 ${c.count} 个文件存在未保存的修改，关闭后将丢失。`
    : `「${c.name}」有未保存的修改，关闭后将丢失。`
})

function requestCloseAll() {
  if (dirtyCount.value > 0) { confirm.value = { kind: 'all', count: dirtyCount.value }; return }
  emit('close-all')
}
function requestCloseTab(id: string) {
  const t = props.tabs.find((x) => x.id === id)
  if (!t) return
  if (isDirty(t)) { confirm.value = { kind: 'tab', id, name: t.name }; return }
  emit('close-tab', id)
}
function confirmClose() {
  const c = confirm.value
  confirm.value = null
  if (!c) return
  if (c.kind === 'all') emit('close-all')
  else emit('close-tab', c.id)
}

const box = ref<HTMLElement | null>(null)
const { close } = useModal(() => !!props.editing && !props.minimized, box, () => requestCloseAll())

interface EditorExpose {
  focus: () => void
  resetView: () => void
  getSelection: () => { start: number; end: number; text: string }
  setSelection: (start: number, end?: number) => void
  replaceRange: (start: number, end: number, text: string) => void
  getView: () => { top: number; start: number; end: number }
  setView: (v: { top: number; start: number; end: number }) => void
}
const editorRef = ref<EditorExpose | null>(null)

/** 每个标签自己的滚动/选区：切标签回来不跳回顶部。 */
const viewCache = new Map<string, { top: number; start: number; end: number }>()
watch(
  () => props.editing?.id,
  async (id, prevId) => {
    if (prevId && editorRef.value) viewCache.set(prevId, editorRef.value.getView())
    if (!id) { viewCache.clear(); return }
    await nextTick()
    const v = viewCache.get(id)
    if (v) editorRef.value?.setView(v)
    else editorRef.value?.resetView()
  },
)

function onModalKeydown(ev: KeyboardEvent) {
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
    ev.preventDefault()
    if (props.canWrite && props.editing && !props.editing.hasMore) emit('save')
  }
}

async function doCopy() {
  const el = editorRef.value
  if (!el) return
  const sel = el.getSelection()
  if (!sel.text) { toast('请先选择要复制的内容', 'warn'); return }
  const ok = await copyText(sel.text)
  el.focus()
  el.setSelection(sel.start, sel.end)
  if (!ok) { toast('复制失败，请使用 Ctrl+C', 'warn'); return }
  toast('已复制')
}

async function doCut() {
  if (!props.canWrite) return
  const el = editorRef.value
  if (!el) return
  const sel = el.getSelection()
  if (!sel.text) { toast('请先选择要剪切的内容', 'warn'); return }
  const ok = await copyText(sel.text)
  if (!ok) { toast('剪切失败，请使用 Ctrl+X', 'warn'); return }
  el.replaceRange(sel.start, sel.end, '')
  toast('已剪切')
}

async function doPaste() {
  if (!props.canWrite) return
  const el = editorRef.value
  if (!el) return
  let text: string | null = null
  try {
    if (navigator.clipboard?.readText) text = await navigator.clipboard.readText()
  } catch { text = null }
  if (text === null) { toast('无法读取剪贴板，请使用 Ctrl+V 粘贴', 'warn'); return }
  if (!text) return
  const sel = el.getSelection()
  el.replaceRange(sel.start, sel.end, text)
}
</script>

<template>
  <Teleport to="body">
    <div v-if="editing" v-show="!minimized" class="mask" @click.self="close">
      <div ref="box" class="modal file-editor-modal" :class="{ 'is-max': maximized }"
        role="dialog" aria-modal="true" :aria-label="`编辑 ${editing.name}`" @keydown="onModalKeydown">
        <div class="fe-head">
          <div class="fe-tabs" role="tablist" aria-label="已打开的文件">
            <div v-for="t in tabs" :key="t.id" class="fe-tab" :class="{ on: t.id === editing.id }"
              role="tab" :aria-selected="t.id === editing.id" tabindex="0" :title="t.id"
              @click="emit('activate', t.id)"
              @keydown.enter.prevent="emit('activate', t.id)"
              @keydown.space.prevent="emit('activate', t.id)">
              <Icon name="file" :size="13" class="fe-tab-ic" />
              <span class="fe-tab-name">{{ t.name }}</span>
              <span v-if="isDirty(t)" class="fe-dot" title="未保存" aria-label="未保存" />
              <button class="fe-tab-x" type="button" :aria-label="`关闭 ${t.name}`"
                :title="`关闭 ${t.name}`" @click.stop="requestCloseTab(t.id)">
                <Icon name="close" :size="10" />
              </button>
            </div>
          </div>
          <div class="fe-win">
            <button class="fe-win-btn" type="button" title="最小化" aria-label="最小化"
              @click="emit('minimize')">
              <Icon name="minimize" :size="15" />
            </button>
            <button class="fe-win-btn" type="button" :title="maximized ? '还原' : '最大化'"
              :aria-label="maximized ? '还原' : '最大化'" @click="emit('toggle-max')">
              <Icon :name="maximized ? 'restore' : 'maximize'" :size="15" />
            </button>
            <button class="fe-win-btn fe-win-close" type="button" title="关闭" aria-label="关闭"
              @click="close">
              <Icon name="close" :size="16" />
            </button>
          </div>
        </div>

        <div class="fe-toolbar">
          <button class="btn-primary btn-sm" type="button" title="保存 (Ctrl+S)"
            :disabled="!canWrite || editing.hasMore" @click="emit('save')">
            <Icon name="save" :size="14" /><span>保存</span>
          </button>
          <span class="fe-sep" aria-hidden="true" />
          <button class="btn-ghost btn-sm" type="button" title="复制选中内容 (Ctrl+C)"
            @click="doCopy">
            <Icon name="copy" :size="14" /><span>复制</span>
          </button>
          <button class="btn-ghost btn-sm" type="button" title="剪切选中内容 (Ctrl+X)"
            :disabled="!canWrite" @click="doCut">
            <Icon name="scissors" :size="14" /><span>剪切</span>
          </button>
          <button class="btn-ghost btn-sm" type="button" title="粘贴 (Ctrl+V)"
            :disabled="!canWrite" @click="doPaste">
            <Icon name="clipboard" :size="14" /><span>粘贴</span>
          </button>
          <span class="fe-path" :title="editing.id">{{ editing.id }}</span>
        </div>

        <p v-if="editError" class="err" role="alert">{{ editError }}</p>
        <p v-if="editing.hasMore" class="warn" role="alert">
          该文件大于 2MB，编辑器仅载入了前半部分内容。保存已禁用，以免覆盖并截断原文件。请用「下载」取到完整文件后在本地编辑。
        </p>
        <div class="fe-body">
          <LinedTextarea
            ref="editorRef"
            v-model="editing.content"
            fill
            :readonly="!canWrite"
            :filename="editing.id"
            aria-label="文件内容"
          />
        </div>
      </div>
    </div>
  </Teleport>

  <!-- 最小化条：保留会话与多标签，点标签/按钮恢复窗口 -->
  <Teleport to="body">
    <div v-if="minimized && tabs.length" class="fe-minibar" role="region" aria-label="已最小化的编辑窗口">
      <button class="btn-ghost btn-sm fe-mini-restore" type="button" title="还原编辑窗口"
        @click="emit('restore')">
        <Icon name="file" :size="14" /><span>恢复编辑</span>
      </button>
      <div class="fe-mini-tabs">
        <button v-for="t in tabs" :key="t.id" class="fe-mini-tab"
          :class="{ on: t.id === editing?.id }" type="button" :title="t.id"
          :aria-label="`打开 ${t.name}`" @click="emit('activate', t.id)">
          <span class="fe-mini-name">{{ t.name }}</span>
          <span v-if="isDirty(t)" class="fe-dot" title="未保存" aria-label="未保存" />
        </button>
      </div>
    </div>
  </Teleport>

  <ConfirmDialog :open="!!confirm" :level-2="true" danger
    :title="confirmTitle" :detail="confirmDetail"
    @confirm="confirmClose" @cancel="confirm = null" />
</template>

<style scoped>
/* 覆盖 .modal 默认尺寸：头/工具栏固定，编辑区吃满剩余高度并把滚动留在内部 */
.modal.file-editor-modal {
  padding: 0;
  width: min(1100px, 94vw);
  height: 86vh;
  max-height: 86vh;
  overflow: hidden;
}
.modal.file-editor-modal.is-max {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  max-height: 100vh;
  border: 0;
  border-radius: 0;
}

/* 头部：标签条可横向滚动，窗口按钮固定右侧 */
.fe-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 42px;
  padding: 6px 10px 6px 12px;
  border-bottom: 1px solid var(--c-border);
  background: var(--c-surface-2);
}
.fe-tabs {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 2px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
}
.fe-tab {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 210px;
  height: 28px;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 3px 0 8px;
  border-radius: var(--radius-xs);
  color: var(--c-text-dim);
  font-size: var(--fs-12-5);
  cursor: pointer;
  user-select: none;
}
.fe-tab:hover { background: var(--c-hover); color: var(--c-text); }
.fe-tab.on {
  color: var(--c-text);
  background: var(--c-hover);
  box-shadow: inset 0 -2px 0 var(--c-primary);
}
.fe-tab-ic { color: var(--c-text-mute); }
.fe-tab.on .fe-tab-ic { color: var(--c-primary); }
.fe-tab-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fe-tab-x {
  flex: none;
  width: 18px;
  height: 18px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--c-text-mute);
}
.fe-tab-x:hover { background: var(--c-hover); color: var(--c-text); }
.fe-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--c-primary);
}

.fe-win { flex: none; display: flex; align-items: center; gap: 2px; }
.fe-win-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--c-text-dim);
}
.fe-win-btn:hover { background: var(--c-hover); color: var(--c-text); border-color: var(--c-border); }
.fe-win-close:hover { color: var(--c-danger); }

/* 工具栏：文件常规操作 */
.fe-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--c-border);
}
.fe-toolbar .btn-sm { height: 28px; }
.fe-sep { width: 1px; height: 18px; margin: 0 2px; background: var(--c-border); flex: none; }
.fe-path {
  flex: 1 1 auto;
  min-width: 0;
  margin-left: 4px;
  text-align: right;
  font-family: var(--mono);
  font-size: var(--fs-12);
  color: var(--c-text-mute);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-editor-modal.modal > p.err,
.file-editor-modal.modal > p.warn {
  flex: none;
  margin: 8px 12px 0;
  font-size: var(--fs-13);
}
.file-editor-modal.modal > p.err { color: var(--c-danger); }
.file-editor-modal.modal > p.warn { color: var(--c-warn); }

/* 编辑区：唯一可伸缩的 flex 子项；min-height:0 保证内部滚动而不是撑出弹窗 */
.fe-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  padding: 10px 12px 12px;
  box-sizing: border-box;
}

/* 最小化条 */
.fe-minibar {
  position: fixed;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 50;
  max-width: min(900px, 92vw);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  background: var(--c-surface-2);
  border: 1px solid var(--c-border-strong);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg);
  box-sizing: border-box;
}
.fe-mini-restore { flex: none; }
.fe-mini-tabs {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: thin;
}
.fe-mini-tab {
  flex: 0 1 auto;
  max-width: 180px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 9px;
  border: 1px solid var(--c-border);
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--c-text-dim);
  font-size: var(--fs-12-5);
  white-space: nowrap;
}
.fe-mini-tab:hover { background: var(--c-hover); color: var(--c-text); }
.fe-mini-tab.on { color: var(--c-text); border-color: var(--c-primary); background: var(--c-active); }
.fe-mini-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
</style>
