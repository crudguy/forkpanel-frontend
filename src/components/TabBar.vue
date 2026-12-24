<script setup lang="ts">
/**
 * 通用 Tab 条：承载同一功能域下的多个子视图（如主机监控的 实时趋势/专业快照/进程管理）。
 *
 * 两种驱动模式：
 * - 路由模式（默认，传 `to`）：激活态按 route.path **精确**比对，不用 router-link-active
 *   以免概览 '/' 在所有页面都亮；点击走 RouterLink 切路由，内容由父级 <RouterView /> 渲染。
 *   这也是大多数页（主机监控/日志/任务/安全）的用法，标题随子路由 meta.title 变化。
 * - 受控模式（传 `value`）：不切路由，仅作为本地 Tab 状态的展示。由父级用 `model-value`
 *   传入当前选中值、`@change` 接收切换意图（父级自己决定要不要重新拉数据）。
 *   容器页面的「容器/镜像」即此模式——同一能力下的两个本地列表视图。
 *
 * `icon` 为可选图标位（当前用 currentColor 着色，激活态白底上自动变白）。
 *
 * 「哪些 Tab 可见」由父级按权限点决定并传给 `tabs`，不与路由表漂移。
 */
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'

const props = defineProps<{
  tabs: { to?: string; value?: string; label: string; icon?: string }[]
  modelValue?: string
  /**
   * 长内容页滚动时把 Tab 吸在顶栏下方（topbar 已 sticky 占 58px）。
   * 只给整页滚动且 TabBar 无 overflow 祖先的页面开（主机监控 / 日志 / 任务 / 安全中心）；
   * 整页定高页（容器 / 服务 / WAF 等）自身不滚，Tab 本就不动。
   * ⚠ 受控模式的 .tabs-row 是 overflow-x:auto 的横滚容器，overflow 祖先会截断 sticky，
   * 这类页不能传本 prop（设置了也不生效）；设置页的吸顶因此落在 row 上
   * （main.css 的 .tabs-row-sticky）。
   * 默认 false：既有调用方零影响。
   */
  sticky?: boolean
}>()
const emit = defineEmits<{ (e: 'change', value: string): void }>()
const route = useRoute()
const router = useRouter()

/** tablist 左右方向键：焦点与激活态一起移动（ARIA tab 模式），到两端循环。 */
function onTablistKeydown(e: KeyboardEvent) {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
  if (!(e.currentTarget instanceof HTMLElement)) return
  const list = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'))
  const i = list.indexOf(document.activeElement as HTMLElement)
  if (i < 0 || !list.length) return
  e.preventDefault()
  const next = e.key === 'ArrowRight' ? (i + 1) % list.length : (i - 1 + list.length) % list.length
  const tab = props.tabs[next]
  if (!tab) return
  list[next].focus()
  if (tab.to) void router.push(tab.to)
  else if (tab.value !== undefined) emit('change', tab.value)
}
</script>

<template>
  <div class="tabs" :class="{ 'tabs-sticky': sticky }" role="tablist" @keydown="onTablistKeydown">
    <template v-for="t in tabs" :key="t.to ?? t.value">
      <RouterLink v-if="t.to" :to="t.to" class="tab"
        :class="{ on: route.path === t.to }" role="tab" :aria-selected="route.path === t.to">
        <Icon v-if="t.icon" :name="t.icon" :size="14" />{{ t.label }}
      </RouterLink>
      <button v-else class="tab" type="button"
        :class="{ on: modelValue === t.value }" role="tab" :aria-selected="modelValue === t.value"
        @click="emit('change', t.value as string)">
        <Icon v-if="t.icon" :name="t.icon" :size="14" />{{ t.label }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.tabs { display: inline-flex; gap: 4px; padding: 4px; align-self: flex-start;
        border: 1px solid var(--seg-border); border-radius: var(--seg-radius); background: var(--seg-bg); }
/* 长内容页吸顶：topbar 已 sticky 占 --topbar-h，Tab 贴在它下方。
   z-index 20 夹在顶栏(30)与内容之间，盖住滚过的表格但不遮弹窗(40)。
   背景换不透明 --c-surface（原 --seg-bg 半透明，滚动内容会透出来），
   阴影标明浮起层级。 */
.tabs.tabs-sticky {
  position: sticky; top: var(--topbar-h); z-index: 20;
  background: var(--c-surface);
  box-shadow: var(--shadow-sm);
}
/* RouterLink 与 button 两种元素都要同样的视觉：button 必须显式重置默认边框/背景/字体 */
.tab { display: inline-flex; align-items: center; gap: 6px; padding: 7px 16px;
       border: none; border-radius: var(--seg-item-radius); background: none;
       font-family: inherit; font-size: var(--fs-13-5);
       color: var(--seg-fg); text-decoration: none; cursor: pointer;
       /* 标签是页签名，必须整词可读：窄屏下若允许换行，"AI 接入"会被折成
          「AI / 接入」两行、页签条高度翻倍且各项高低不齐。不换行 + 外层
          .tabs-slot 的 overflow-x:auto（容器自带）＝整条横向滚动。 */
       white-space: nowrap; flex: none;
       transition: color .15s ease, background .15s ease; }
.tab:hover { color: var(--c-text); }
.tab.on { background: var(--seg-on-bg); color: var(--seg-on-fg); font-weight: 600; }
</style>
