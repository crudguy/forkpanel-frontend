<script setup lang="ts">
/**
 * 字段说明气泡：一串「怎么填 / 这是什么」的说明文字，默认折叠成标签旁的一个小图标，
 * 悬停（或键盘 focus）才展开。用途是**把常驻的说明段落从版面里收走**——
 * 表单里每个框下面都压两三行解释，十来个字段就能把一屏挤成一屏半，
 * 用户真正要动的输入框反而被推到滚动区外面。
 *
 * 分工（不要互相替代）：
 * - HintTip     可选/补充说明 → 收起。它是「想了解再接」的信息。
 * - .field-err  字段错误 → **必须常驻**，挂在输入框正下方，不能藏。
 * - .hint-note.is-warn / is-danger  后果预警（会丢数据、会以 root 跑）→ **必须常驻**，
 *   把「删卷」「不加密存密钥」这类结论藏进悬停提示等于不想让人看见。
 *
 * 实现要点：
 * - 气泡 **Teleport 到 body + position:fixed**。弹窗内容区是 overflow:auto，
 *   气泡若留在原地会被裁掉半截（且 z-index 再高也没用，裁剪的是祖先容器）。
 * - 定位在打开时按锚点 rect 计算，气泡宽度先量后摆，左右夹在视口内；上方放不下
 *   就翻到下方。滚动/缩放时重算，锚点滚出视口则直接收起。
 * - Esc 在 **window 捕获阶段** 抢在弹窗之前处理：useModal 的 Esc 挂在 document
 *   捕获阶段，同节点同阶段按注册顺序触发，父弹窗一定先收到。window 在捕获路径上
 *   更靠前，能先关气泡并截断传播，否则「关提示」会连带把整个弹窗关掉。
 * - 触发元素是 button（可 Tab 到达、可读屏），点它不让事件冒泡到外层 label，
 *   否则会顺带聚焦到输入框。
 */
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import Icon from '@/components/Icon.vue'

const props = withDefaults(defineProps<{
  /** 说明正文。支持 \n 换行（渲染为 pre-line）。 */
  text?: string
  /** 读屏念的名字，如「监听端口说明」；缺省用「字段说明」。 */
  label?: string
}>(), { text: '', label: '字段说明' })

const tipId = `hint-tip-${useId()}`

const open = ref(false)
const anchor = ref<HTMLButtonElement | null>(null)
const bubble = ref<HTMLElement | null>(null)
const pos = ref({ top: 0, left: 0 })
const side = ref<'top' | 'bottom'>('top')

const hasText = computed(() => props.text.trim().length > 0)

function place() {
  const a = anchor.value
  const b = bubble.value
  if (!a || !b) return
  const r = a.getBoundingClientRect()
  const br = b.getBoundingClientRect()
  const vw = document.documentElement.clientWidth
  const vh = document.documentElement.clientHeight
  const gap = 8
  const pad = 10
  let left = r.left + r.width / 2 - br.width / 2
  left = Math.max(pad, Math.min(left, vw - br.width - pad))
  let top = r.top - br.height - gap
  let s: 'top' | 'bottom' = 'top'
  if (top < pad) {
    top = r.bottom + gap
    s = 'bottom'
  }
  // 下方也放不下（矮窗）时贴底，至少保证整块可见
  if (top + br.height > vh - pad) top = Math.max(pad, vh - br.height - pad)
  side.value = s
  pos.value = { top: Math.round(top), left: Math.round(left) }
}

function show() {
  if (!hasText.value) return
  open.value = true
  void nextTick(() => {
    place()
    // 字体加载/换行可能改变气泡高度，下一帧再校一次
    requestAnimationFrame(place)
  })
}
function hide() { open.value = false }

/** 滚动（含弹窗内容区，scroll 不冒泡但捕获阶段可拿到）与缩放时跟随；锚点滚出视口则收起。 */
function onViewportChange() {
  if (!open.value) return
  const a = anchor.value
  if (!a) { hide(); return }
  const r = a.getBoundingClientRect()
  if (r.bottom < 0 || r.top > window.innerHeight) { hide(); return }
  place()
}

function onKeydown(e: KeyboardEvent) {
  if (!open.value || e.key !== 'Escape') return
  // 抢在 useModal（document 捕获）之前：先关提示，不要连带关掉整个弹窗
  e.stopPropagation()
  e.stopImmediatePropagation()
  hide()
}

watch(open, (v) => {
  if (v) {
    window.addEventListener('scroll', onViewportChange, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('keydown', onKeydown, true)
  } else {
    window.removeEventListener('scroll', onViewportChange, true)
    window.removeEventListener('resize', onViewportChange)
    window.removeEventListener('keydown', onKeydown, true)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onViewportChange, true)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('keydown', onKeydown, true)
})
</script>

<template>
  <span v-if="hasText" class="hint-tip-wrap">
    <button
      ref="anchor"
      class="hint-tip"
      :class="{ 'is-open': open }"
      type="button"
      :aria-label="label"
      :aria-describedby="open ? tipId : undefined"
      @mouseenter="show"
      @mouseleave="hide"
      @focus="show"
      @blur="hide"
      @click.prevent.stop="open ? hide() : show()"
      @keydown.esc.prevent.stop="hide"
    >
      <Icon name="info" :size="13" />
    </button>
    <Teleport to="body">
      <div
        v-if="open"
        :id="tipId"
        ref="bubble"
        class="hint-tip-bubble"
        :class="`side-${side}`"
        role="tooltip"
        :style="{ top: pos.top + 'px', left: pos.left + 'px' }"
      >{{ text }}</div>
    </Teleport>
  </span>
</template>

<style scoped>
.hint-tip-wrap { display: inline-flex; align-items: center; vertical-align: -2px; }
/* 图标按钮：14px 见方，静音色，不与字段名抢注意力；hover/打开态提到正文色。 */
.hint-tip {
  display: inline-flex; align-items: center; justify-content: center;
  width: 15px; height: 15px; padding: 0; margin-left: 4px;
  border: 0; border-radius: 50%;
  background: transparent; color: var(--c-text-mute);
  cursor: help; line-height: 1;
}
.hint-tip:hover, .hint-tip.is-open { color: var(--c-primary); }
.hint-tip:focus-visible {
  outline: 2px solid var(--c-primary);
  outline-offset: 1px;
}

/* 气泡：Teleport 到 body，不受弹窗 overflow 裁剪 */
.hint-tip-bubble {
  position: fixed;
  /* 90：压过弹窗(50)/二级浮层(60)/帮助层(70)/命令面板(80)，但不盖住 toast(100)。
     语义已登记在 main.css 层级总表与 check-zindex.mjs 的白名单。 */
  z-index: 90;
  max-width: min(340px, calc(100vw - 20px));
  padding: 8px 10px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--c-border-strong);
  background: var(--c-surface-2);
  box-shadow: var(--shadow-lg);
  color: var(--c-text);
  font-size: var(--fs-12-5);
  font-weight: 400;
  line-height: 1.6;
  white-space: pre-line;
  pointer-events: none;
}
</style>
