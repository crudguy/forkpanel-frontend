<script setup lang="ts">
/**
 * 多路由表（站点类型 = routed 时在「路由与后端」分区内）。
 *
 * 从 SiteFormDialog 抽出来的是一块**自带全部触发点**的编辑区：增删行、行内字段、
 * 路由级根目录选择。它只需要知道「当前有哪些行、能不能写」，不需要知道保存流程。
 *
 * ⚠ 本组件根节点 `.routes` 是站点表单 grid 的直接子项，跨列由**自己的 scoped 样式**
 *   声明（`grid-column: 1 / -1`）——不要指望父级 `.modal-body .sector > .routes`：
 *   scoped 选择器不会命中子组件根节点（实测 Vue 3.5），那条规则只会在父级恒不生效。
 */
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import type { RouteRow } from '@/composables/siteFormModel'

const props = defineProps<{
  /** 与父级共享同一个响应式数组：字段编辑直接写回行对象 */
  routes: RouteRow[]
  /** 该分区的字段级错误（前缀重复 / 缺兜底等） */
  fieldErr?: string
  canManage: boolean
  webSupported: boolean
  isCaddy: boolean
}>()
const emit = defineEmits<{
  add: []
  remove: [number]
  /** 请求父级打开目录选择器（选择器状态与回调在 useSiteDirPickers） */
  'pick-root': [number]
}>()
</script>

<template>
  <div class="routes" data-f="routes" :class="{ 'has-err': fieldErr }">
    <div class="routes-head">
      <span class="routes-title">路由表<HintTip
        text="按前缀长度降序匹配；必须有一条 / 兜底。\n典型用法：/ 静态（SPA）+ /api 反代到后端。\n静态路由可单独指定根目录；PHP 路由填入口脚本（如 /public/index.php），整个前缀交给框架自己路由。"
        label="路由表说明" /></span>
      <button type="button" class="btn-ghost btn-sm" @click="emit('add')">
        <Icon name="plus" :size="13" /> 添加路由
      </button>
    </div>
    <div v-for="(r, i) in props.routes" :key="i" class="route-row">
      <input v-model="r.prefix" class="rt-prefix" placeholder="/api" :aria-label="`第 ${i + 1} 条路由的前缀`" />
      <select v-model="r.kind" class="rt-kind" :aria-label="`第 ${i + 1} 条路由的类型`">
        <option value="static">静态</option>
        <option value="proxy">反向代理</option>
        <option value="php">PHP</option>
      </select>
      <input v-if="r.kind === 'proxy'" v-model="r.upstreams" class="rt-target"
        placeholder="http://127.0.0.1:3000" :aria-label="`第 ${i + 1} 条路由的后端`" />
      <input v-else-if="r.kind === 'php'" v-model="r.fpm" class="rt-target"
        placeholder="unix:/run/php/php8.2-fpm.sock" :aria-label="`第 ${i + 1} 条路由的 php-fpm`" />
      <template v-else-if="r.kind === 'static'">
        <label class="rt-root" :title="'留空则用站点根目录；填了则这条静态路由从它自己的目录读文件'">
          <input v-model="r.root" class="rt-target" placeholder="留空=站点根目录"
            :aria-label="`第 ${i + 1} 条路由的根目录`" />
          <button type="button" class="btn-ghost btn-sm rt-dir" :disabled="!props.canManage"
            @click="emit('pick-root', i)" :aria-label="`浏览第 ${i + 1} 条路由的根目录`">
            <Icon name="folder" :size="13" /> 目录
          </button>
        </label>
        <label class="rt-spa" :title="'未命中文件时回退到 /index.html（history 路由单页应用）'">
          <input type="checkbox" v-model="r.spa" /> SPA
        </label>
      </template>
      <input v-if="r.kind === 'php'" v-model="r.frontController" class="rt-target"
        placeholder="/public/index.php" :disabled="!props.webSupported"
        :title="props.isCaddy ? 'Caddy 下会把整个前缀 rewrite 到该入口脚本（front controller）' : ''"
        :aria-label="`第 ${i + 1} 条路由的入口脚本`" />
      <button type="button" class="btn-ghost btn-sm rt-del" aria-label="删除该路由" title="删除该路由"
        :disabled="props.routes.length <= 1" @click="emit('remove', i)">
        <Icon name="trash" :size="13" />
      </button>
    </div>
    <p class="field-err" v-if="props.fieldErr">{{ props.fieldErr }}</p>
  </div>
</template>

<style scoped>
/* 本组件根节点是站点表单 grid 的直接子项：跨列必须自己声明（见文件头）。 */
.routes { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 8px;
  max-height: 45vh; overflow-y: auto; }
.routes-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.routes-title { font-size: var(--fs-13); color: var(--c-text); }
.routes-title em { font-style: normal; margin-left: 8px; color: var(--c-text-dim); font-size: var(--fs-12); }
/* 一条路由 = 一行：root 是唯一可伸缩项（grow/shrink），其余固定列永不错行；
   窄到放不下时由 root 收缩兜底，避免 SPA/删除被挤到第二行 */
.route-row { display: flex; gap: 5px; align-items: center; flex-wrap: nowrap; }
/* 前缀列固定宽：它是这张表的主键，太宽会让后面的目标字段被挤出视野 */
.route-row .rt-prefix { flex: 0 0 116px; min-width: 0; }
.route-row .rt-kind   { flex: 0 0 80px; }
.route-row .rt-target { flex: 1 1 220px; min-width: 0; }
.route-row .rt-spa { flex: none; display: flex; align-items: center; gap: 5px;
  font-size: var(--fs-12-5); color: var(--c-text-dim); white-space: nowrap; }
/* 原生勾选框必须复位 width——全局 `input { width: 100% }` 会让它撑满整行 */
.route-row .rt-spa input { width: auto; }
/* 路由级根目录：label 包 input + 目录按钮，整体占弹性宽 */
.route-row .rt-root { flex: 1 1 160px; min-width: 0; display: flex; gap: 8px; align-items: center; }
.route-row .rt-root input { flex: 1 1 auto; min-width: 0; }
.route-row .rt-dir { flex: none; }
.route-row .rt-del { flex: none; }
.routes.has-err .rt-prefix, .routes.has-err .rt-kind { border-color: var(--c-danger); }
</style>
