<script setup lang="ts">
/**
 * 通用目录 / 文件选择器（树形，全文件系统浏览）：复用 /api/v1/files/list，
 * 树根固定在服务器根目录 `/`，可逐级展开任意层级。
 *
 * mode:
 * - 'dir'（默认）：只列目录，点行即选中某个目录（用于「工作目录」「站点根目录」）。
 * - 'file'：目录仍可展开导航，同时列出文件；点文件即选中（用于「启动命令」选可执行文件）。
 *           目录在文件模式下仅用于导航，点行会展开而非选中。
 *
 * 打开时自动展开到 initialPath（通常是工作目录，方便着陆），
 * 但用户可一路回退到 `/`、再进入任意目录——不受 site_root 约束。
 * 越界保存时由后端 resolve_site_root 报错，并在上层弹窗呈现。
 */
import { ref, reactive, computed, watch, nextTick } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import { useModal } from '@/composables/useModal'
import { baseName, joinPath, normalizePath, parentPath } from '@/composables/filePath'

interface Node {
  path: string
  name: string
  kind: 'dir' | 'symlink' | 'file'
  expanded: boolean
  loaded: boolean
  loading: boolean
  error: string
  children: string[] // 子路径列表
}

const props = defineProps<{ open: boolean; initialPath?: string; mode?: 'dir' | 'file' }>()
const emit = defineEmits<{ (e: 'select', p: string): void; (e: 'cancel'): void }>()

// 路径工具此前本组件、AppsView、FilesView **各写一份**，边界还各差一点（尾斜杠输入、
// 根目录拼接），统一走 composables/filePath（理由与坑位集中记在那里）。
// 原名保留为别名，让本文件其余部分零改动。
const norm = normalizePath
const basename = baseName
const joinDir = joinPath
// ⚠ 到顶用 null 表示（「向上」按钮据此禁用）——这是**本组件**的语义：要的是「有没有
//   上级」，不是「上级是谁」。共享的 parentPath 到顶一律停在 `/`，故在此包一层。
const parentOf = (p: string) => (p === '/' ? null : parentPath(p))

const ROOT = '/'
const nodes = reactive<Record<string, Node>>({})
const selected = ref<string | null>(null)
const treeEl = ref<HTMLElement | null>(null)
const newName = ref('')
const formError = ref('')

// Esc 关闭 + Tab 焦点陷阱 + 打开聚焦 + 关闭后焦点返还。此前本组件三者皆无：
// 键盘用户从「浏览目录」进来后既退不出（无 Esc），焦点也不会还给触发按钮。
// X 按钮 / 点遮罩 / 取消按钮统一走返回的 modalClose。
const box = ref<HTMLElement | null>(null)
const { close: modalClose } = useModal(() => props.open, box, () => emit('cancel'))

function mkNode(path: string, name: string, kind: 'dir' | 'symlink' | 'file'): Node {
  return { path, name, kind, expanded: false, loaded: false, loading: false, error: '', children: [] }
}

/** 目录在前、符号链接次之、文件在后的稳定排序，避免每次刷新顺序乱跳。 */
function rankOf(k: string) { return k === 'dir' ? 0 : k === 'symlink' ? 1 : 2 }

async function loadChildren(path: string) {
  const n = nodes[path] ?? (nodes[path] = mkNode(path, basename(path), 'dir'))
  if (n.kind !== 'dir' || n.loading) return
  n.loading = true; n.error = ''
  try {
    const r = await api.get<{ entries: { name: string; kind: string; modified: number }[] }>(
      API.files.list(), { params: { path, hidden: false } })
    const wantFile = props.mode === 'file'
    const kids = (r.entries ?? [])
      // 目录模式下只收目录与符号链接；文件模式额外收文件
      .filter((e) => e.kind === 'dir' || e.kind === 'symlink' || (wantFile && e.kind === 'file'))
      .sort((a, b) => {
        const ra = rankOf(a.kind), rb = rankOf(b.kind)
        if (ra !== rb) return ra - rb
        return a.name.localeCompare(b.name)
      })
      .map((e) => {
        const cp = joinDir(path, e.name)
        const k: 'dir' | 'symlink' | 'file' =
          e.kind === 'file' ? 'file' : (e.kind === 'symlink' ? 'symlink' : 'dir')
        if (!nodes[cp]) nodes[cp] = mkNode(cp, e.name, k)
        return cp
      })
    n.children = kids
    n.loaded = true
    n.expanded = true // 加载即展开，使展开链路保持可见
    ensureChildVisible(path) // 被 hidden 过滤掉的层显式接回树上，见函数注释
  } catch (e) {
    n.error = errorText(e)
  } finally { n.loading = false }
}

/// 把 `path` 接回父节点的 children（若缺失）。
///
/// 存在的理由：列表接口一律带 `hidden=false`，隐藏目录（如 `.workbuddy`）不会出现
/// 在父级结果里。可站点根目录完全可能落在隐藏目录下——此时 walk 走到父级就断了，
/// 整条**已经展开**的链在视觉上凭空消失。expandTo 既已显式加载这一层，就把它接回
/// 树上，否则"自动展开到 site_root"只是后台白干活。
function ensureChildVisible(path: string) {
  const par = parentOf(path)
  if (!par) return
  const pn = nodes[par]
  if (!pn || !pn.loaded || pn.children.includes(path)) return
  pn.children.push(path)
  pn.children.sort((a, b) => basename(a).localeCompare(basename(b)))
}

// 从根目录逐层展开到 target，使 target 在打开时即处于可见路径上
async function expandTo(target: string) {
  const t = norm(target)
  await loadChildren(ROOT)
  if (t === ROOT) return
  const segs = t.split('/').filter(Boolean)
  let acc = ''
  for (const s of segs) {
    acc += '/' + s
    await loadChildren(acc)
  }
}

/** 行点击：目录模式下点行即选中；文件模式下目录仅导航、文件才选中。 */
function onRowClick(n: Node) {
  if (n.kind === 'dir') {
    if (props.mode === 'file') toggle(n.path)
    else select(n.path)
  } else {
    select(n.path)
  }
}

/** 行键盘激活：Enter/Space 走与点击同一入口；展开按钮自身的按键不重复触发行。 */
function onRowKeydown(n: Node, e: KeyboardEvent) {
  if (e.target !== e.currentTarget) return
  onRowClick(n)
}

function toggle(path: string) {
  const n = nodes[path]
  if (!n || n.kind !== 'dir') return
  if (n.expanded) { n.expanded = false; return }
  if (!n.loaded) loadChildren(path)
  else n.expanded = true
}

function select(path: string) { selected.value = path; formError.value = '' }

function ensureRoot() {
  for (const k in nodes) delete nodes[k] // 每次打开重新拉，避免陈旧缓存
  nodes[ROOT] = mkNode(ROOT, '/', 'dir')
  selected.value = null
  newName.value = ''
  formError.value = ''
  const ip = norm(props.initialPath || ROOT)
  expandTo(ip).then(async () => {
    const n = nodes[ip]
    // 初始路径真实存在则预选中，方便直接确认（文件模式下 ip 为目录，目录可预选）
    if (n && n.loaded && !n.error) selected.value = ip
    // 把选中行滚进视野：树默认停在最顶层，不滚动的话"展开到 site_root"
    // 等于把人送到楼下就走了——看得见路径才算着陆。
    await nextTick()
    treeEl.value?.querySelector('.row.sel')?.scrollIntoView({ block: 'center' })
  })
}

// 深度优先展平：只收集「已展开」节点的子级，得到当前可见行 + 层级深度
const visibleRows = computed(() => {
  const rows: { node: Node; depth: number }[] = []
  const walk = (path: string, depth: number) => {
    const n = nodes[path]
    if (!n) return
    rows.push({ node: n, depth })
    if (n.expanded) for (const c of n.children) walk(c, depth + 1)
  }
  walk(ROOT, 0)
  return rows
})

async function doMkdir() {
  const base = selected.value ?? ROOT
  const n = newName.value.trim()
  if (!n) return
  formError.value = ''
  try {
    await api.post(API.files.mkdir(), { path: joinDir(base, n) })
    newName.value = ''
    const bn = nodes[base]
    if (bn && bn.kind === 'dir') {
      if (!bn.loaded) await loadChildren(base)
      else { bn.expanded = true; await loadChildren(base) }
    }
    selected.value = joinDir(base, n)
  } catch (e) { formError.value = errorText(e) }
}

watch(() => props.open, (v) => { if (v) ensureRoot() })
</script>

<template>
  <!-- 二级浮层（可从一级弹窗内部再弹出），故用 .level-2 抬层级；此前此处写死 z-index:60 -->
  <div v-if="open" class="mask level-2" @click.self="modalClose">
    <div ref="box" class="modal" role="dialog" aria-modal="true">
      <div class="modal-head">
        <h3 class="modal-title">
          选择{{ mode === 'file' ? '可执行文件' : '目录' }}
          <!-- 标题里的静态说明收进气泡（文案随 mode 变化，逐字保留原文） -->
          <HintTip :text="mode === 'file'
            ? '浏览服务器目录，点文件即选中；参数为命令后自行追加'
            : '可浏览服务器任意目录，仅显示目录'" label="选择器说明" />
        </h3>
        <button class="modal-close" type="button" aria-label="关闭" @click="modalClose">
          <Icon name="close" :size="16" />
        </button>
      </div>

      <div class="tree" ref="treeEl" role="tree">
        <div v-if="!visibleRows.length" class="dim empty">加载中…</div>
        <template v-for="row in visibleRows" :key="row.node.path">
          <div class="row" :class="{ sel: selected === row.node.path }" role="treeitem" tabindex="0"
            :aria-expanded="row.node.kind === 'dir' ? row.node.expanded : undefined"
            :style="{ paddingLeft: 8 + row.depth * 16 + 'px' }"
            @click="onRowClick(row.node)"
            @keydown.enter="onRowKeydown(row.node, $event)"
            @keydown.space.prevent="onRowKeydown(row.node, $event)">
            <button v-if="row.node.kind === 'dir'" class="tw" :class="{ open: row.node.expanded }"
              @click.stop="toggle(row.node.path)" :aria-label="`${row.node.expanded ? '折叠' : '展开'} ${row.node.name}`">
              <Icon name="chevron" :size="13" />
            </button>
            <span v-else class="tw ph" />
            <Icon :name="row.node.kind === 'file' ? 'file' : 'folder'" :size="15" />
            <span class="nm">{{ row.node.name }}</span>
            <span v-if="row.node.kind === 'symlink'" class="dim tiny link">链接</span>
            <span v-else-if="row.node.kind === 'file'" class="dim tiny link">文件</span>
            <Icon v-if="selected === row.node.path" class="check" name="check" :size="14" />
          </div>
          <p v-if="row.node.error" class="err" role="alert" :style="{ paddingLeft: 8 + (row.depth + 1) * 16 + 'px' }">
            {{ row.node.error }}
          </p>
        </template>
      </div>

      <p v-if="formError" class="err-bar" role="alert">{{ formError }}</p>

      <div v-if="mode !== 'file'" class="newdir">
        <input v-model="newName" placeholder="在所选目录内新建子目录" @keyup.enter="doMkdir" />
        <button class="btn-ghost btn-sm" :disabled="!newName.trim()" @click="doMkdir">
          <Icon name="plus" :size="13" /> 新建
        </button>
      </div>

      <div class="selpath dim tiny">
        已选：<code>{{ selected || '（未选择）' }}</code>
      </div>

      <div class="modal-foot">
        <div class="modal-actions">
          <button class="btn-ghost" @click="modalClose">取消</button>
          <button class="btn-primary" :disabled="!selected" @click="emit('select', selected!)">
            {{ mode === 'file' ? '选择此文件' : '选择此目录' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 遮罩 / 弹窗框 / 标题行 / 关闭按钮 / 操作条 / 错误条统一取 main.css 公共类
   （此前整套私有复制：遮罩 .55、宽 540、圆角 12、padding 18/20、z-index 60）。 */
.tree { flex: 1; overflow-y: auto; min-height: 160px; max-height: 44vh;
  border: 1px solid var(--c-border); border-radius: var(--radius-xs); padding: 4px; background: var(--c-surface); }
.tree .empty { padding: 18px; text-align: center; }
.tree .row { display: flex; align-items: center; gap: 6px; width: 100%; text-align: left;
  background: none; border: none; color: var(--c-text); padding: 7px 10px 7px 8px; border-radius: var(--radius-chip);
  cursor: pointer; font-size: var(--fs-13); }
.tree .row:hover { background: color-mix(in srgb, var(--c-primary-2) 10%, transparent); }
.tree .row.sel { background: color-mix(in srgb, var(--c-primary-2) 18%, transparent); outline: 1px solid var(--c-primary); }
.tree .row .nm { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tree .row .tw { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px;
  flex: 0 0 18px; background: none; border: none; color: var(--c-text-dim); cursor: pointer; border-radius: var(--radius-chip); }
.tree .row .tw:hover { background: color-mix(in srgb, var(--c-primary-2) 15%, transparent); color: var(--c-text); }
.tree .row .tw.ph { visibility: hidden; }
.tree .row .tw.open { transform: rotate(90deg); transition: transform .12s ease; }
.tree .row .link { margin-left: 2px; }
.tree .row .check { color: var(--c-primary); margin-left: 4px; flex: 0 0 auto; }
.tree .err { color: var(--c-danger); font-size: var(--fs-12); margin: 2px 0 4px; }

.newdir { display: flex; gap: 8px; margin: 10px 0 4px; }
.newdir input { flex: 1; }
.selpath { margin: 2px 0 6px; word-break: break-all; }
.selpath code { background: var(--c-surface); }
</style>
