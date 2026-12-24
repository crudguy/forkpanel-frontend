<script setup lang="ts">
/**
 * 镜像 Tab（ContainersView 拆分的第一块）。
 *
 * ## 为什么自成一体
 * 原先镜像相关的**一切**都挤在 ContainersView 里：`images` 状态、拉取弹窗、
 * 常用镜像清单、5s 轮询的 `tab === 'images'` 分支、以及三处模板块（常用镜像卡、
 * 镜像表、空态）。六个 Tab 共处一个 script 时，加一个 Tab 要同步改 `load()` 分支、
 * 模板 `v-else-if` 链、轮询 `enabled` 条件三处，漏一处就是静默故障。
 *
 * 现在：**自己加载、自己轮询、自己报错**。父组件只传 `active`（是否当前 Tab）
 * 与 `canManage`（权限位），不再知道镜像的存在。
 *
 * ⚠ 轮询用 `usePolling` 而非手写 interval：隐藏暂停 / 回可见补拉 / 卸载清理
 * 由它统一负责（全站纪律，见 composables/usePolling.ts）。
 */
import { computed, ref, watch } from 'vue'
import { api } from '@/api/client'
import { API } from '@/api/endpoints'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import CreateContainerDialog from '@/components/CreateContainerDialog.vue'
import EmptyState from '@/components/EmptyState.vue'
import Icon from '@/components/Icon.vue'
import RiskBanner from '@/components/RiskBanner.vue'
import HintTip from '@/components/HintTip.vue'
import PullImageDialog from '@/components/PullImageDialog.vue'
import SortTh from '@/components/SortTh.vue'
import TablePager from '@/components/TablePager.vue'
import { usePolling } from '@/composables/usePolling'
import { useRowLoad } from '@/composables/useRowLoad'
import { useTableControls, type SortColumn } from '@/composables/useTableControls'
import { POPULAR_IMAGES, filterPopular, groupByCategory, isPulled } from '@/composables/popularImages'
import { toast, toastError } from '@/composables/useToast'

interface Image {
  id: string; repository: string; tag: string; size: string; created: string
}

const props = defineProps<{
  /** 是否为当前激活的 Tab（决定要不要轮询） */
  active: boolean
  /** container.manage：拉取是写操作，缺权限时按钮置灰 */
  canManage: boolean
}>()

const images = ref<Image[]>([])
// 状态机与列表策略（失败清列表 / 轮询成功自愈清错）统一走 useRowLoad
const { loading, error, load } = useRowLoad(
  () => api.get<Image[]>(API.containers.images()), images,
)

// 切到本 Tab 时拉一次（挂载即激活，`immediate` 让首次进入也有数据）
watch(() => props.active, (v) => { if (v) void load() }, { immediate: true })

// 镜像 5s 一轮（沿用原间隔）：镜像列表会因外部 docker pull/build 变化
usePolling({ fn: () => load(true), ms: 5000, enabled: () => props.active })

/** docker 的体积串（`55.3MB` / `0B` / `1.2GB`）转字节，仅供「体积」列排序；无法解析按 0。 */
function sizeBytes(s: string): number {
  const m = /^([\d.]+)\s*([kmgt]?b)$/i.exec((s ?? '').trim())
  if (!m) return 0
  const mul: Record<string, number> = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }
  return Number(m[1]) * (mul[m[2].toUpperCase()] ?? 1)
}

// 全站表格约定：分页 + 排序走 useTableControls，页脚用 <TablePager>。
// 默认按仓库名升序：列表每 5s 轮询重建快照，按仓库名排让同一 repo 的多个 tag 相邻，
// 行位置也不随刷新跳动。
const imageSortCols: SortColumn<Image>[] = [
  { key: 'repository', dir: 'asc', compare: (a, b) => (a.repository ?? '').localeCompare(b.repository ?? '') },
  { key: 'tag', dir: 'asc', compare: (a, b) => (a.tag ?? '').localeCompare(b.tag ?? '') },
  { key: 'id', dir: 'asc', compare: (a, b) => (a.id ?? '').localeCompare(b.id ?? '') },
  // 指标列：首次点击把大的放前面
  { key: 'size', dir: 'desc', compare: (a, b) => sizeBytes(a.size) - sizeBytes(b.size) },
  // createdAt 是 docker 的绝对时间串（`2026-07-11 10:00:00 +0800 CST`），同格式可直接比较
  { key: 'created', dir: 'desc', compare: (a, b) => (a.created ?? '').localeCompare(b.created ?? '') },
]
const { size, page, pageCount, pageRows, total, sortDir, toggleSort, changeSize, gotoPage, isSorted } =
  useTableControls<Image>({
    rows: images, defaultSize: 100, defaultSort: { key: 'repository', dir: 'asc' }, columns: imageSortCols,
    persistKey: 'containers.images',
  })

// ── 常用镜像（内置清单，只列镜像名；tag 在拉取弹窗里确认）──
const popularQ = ref('')
/** 传给拉取弹窗的预填值（空串=从"拉取/更新镜像"按钮进入，不预填） */
const pullPreset = ref('')
const popularGroups = computed(() => groupByCategory(filterPopular(POPULAR_IMAGES, popularQ.value)))
/** 已在本地存在的镜像名集合（任一 tag 有即算），用于显示「已拉取」 */
const pulledRefs = computed(() => {
  const set = new Set<string>()
  for (const i of POPULAR_IMAGES) {
    if (isPulled(i.ref, images.value)) set.add(i.ref)
  }
  return set
})

/** 统一拉取入口：列表按钮带预填，工具栏按钮不带 */
function openPull(ref = '') {
  pullPreset.value = ref
  pullOpen.value = true
}

// 拉取 / 更新镜像（docker pull，写操作）：弹窗 + POST，受 container.manage 门控。
const pullOpen = ref(false)
const pullBusy = ref(false)
async function onPull(image: string) {
  pullBusy.value = true
  try {
    const r = await api.post<{ repository: string; tag: string }>(API.containers.pull(), { image })
    toast(`已拉取镜像 ${r.repository}:${r.tag}（可在「镜像」页查看）`)
    pullOpen.value = false
    await load()
  } catch (e) { toastError(e) }
  finally { pullBusy.value = false }
}

// ── 行级操作：拉取 / 创建容器 / 删除 ──
// 每行三个动作各自独立 busy（只禁用正在操作的那行），与容器 Tab 同范式。
const acting = ref<Set<string>>(new Set())
function isActing(key: string) { return acting.value.has(key) }
function setActing(key: string, on: boolean) {
  const s = new Set(acting.value)
  if (on) s.add(key); else s.delete(key)
  acting.value = s
}

/** 创建容器载荷（与 CreateContainerDialog emit 结构一致；未填可选项省略）。 */
interface CreateContainerPayload {
  name: string; image: string; confirm_token: string
  cmd?: string[]; ports?: string[]; env?: string[]; volumes?: string[]
  restart?: string; cpu_quota?: number; mem_limit?: string
}

/** 悬空镜像（`<none>:<none>`）：没有可用的 repo:tag —— 拉取/创建容器不可用，删除按 ID。 */
function isDangling(i: Image) { return i.repository === '<none>' || i.tag === '<none>' }
/** 操作引用：普通镜像用 `repo:tag`（删的是这个 tag），悬空镜像退回镜像 ID。 */
function imageRef(i: Image) { return isDangling(i) ? i.id : `${i.repository}:${i.tag}` }

/** 用已有镜像创建容器：预填镜像并打开创建弹窗（仍需手输确认词「创建容器」）。 */
const createOpen = ref(false)
const createBusy = ref(false)
const createImage = ref('')
function openCreate(i: Image) {
  if (isDangling(i)) return
  createImage.value = imageRef(i)
  createOpen.value = true
}
async function onCreated(p: CreateContainerPayload) {
  createBusy.value = true
  try {
    const r = await api.post<{ id: string; name: string; state: string }>(API.containers.create(), p)
    toast(`已创建容器 ${r.name}（状态 ${r.state}，请到「容器」Tab 启动）`)
    createOpen.value = false
  } catch (e) { toastError(e) }
  finally { createBusy.value = false }
}

// 删除镜像（docker rmi，**不带 -f**）：被容器引用时后端返回 502 + stderr，原样提示。
const delTarget = ref<Image | null>(null)
const delDetail = computed(() => {
  const i = delTarget.value
  if (!i) return ''
  return `将删除本地镜像「${imageRef(i)}」。\n\n删除后如需再用须重新拉取（网络下载）。镜像被容器引用时会被守护进程拒绝（docker rmi 不带 -f），请先到「容器」Tab 删除相关容器。`
})
async function doRemoveImage() {
  const i = delTarget.value
  if (!i) return
  const key = imageRef(i)
  setActing(key, true)
  try {
    await api.del(API.containers.removeImage(key))
    toast(`已删除镜像 ${key}`)
  } catch (e) { toastError(e) }
  finally {
    setActing(key, false)
    delTarget.value = null
    await load()
  }
}
function onDelCancel() { delTarget.value = null }

/** 短 ID（12 位，与 `docker ps` 默认展示一致）；完整值放 title 供核对。 */
function shortId(id: string) {
  if (id.startsWith('sha256:')) return id.slice(7, 19)
  return id.length > 12 ? id.slice(0, 12) : id
}

/** 本 Tab 的能力边界说明（info 级）：**必须常驻**（RiskBanner）——
 *  空环境里恰恰最需要解释「为什么没有创建入口」，收进气泡就只剩一片空白
 *  （见 boundaryGuidance.behavior.test.ts）。文案单点定义，避免两处写两遍。 */
const IMAGES_NOTE = '删除镜像已接入面板（docker rmi，不带 -f）：被容器引用的镜像会被拒绝，请先到「容器」Tab 删除相关容器；删除后如需再用须重新拉取。'
</script>

<template>
  <div class="list-grow">
    <p v-if="error" class="err" role="alert">
      {{ error }}<button class="btn-ghost btn-sm err-retry" type="button" @click="load()">重试</button>
    </p>

    <!-- 能力边界说明（info 级，非后果预警）：**必须常驻**（RiskBanner）。
         空环境里恰恰最需要解释「为什么没有创建入口」，收进气泡就只剩一片空白
         （见 boundaryGuidance.behavior.test.ts）。 -->
    <RiskBanner level="info" :text="IMAGES_NOTE" />
    <!-- ── 已拉取的镜像（置顶：本机实际已有的镜像优先展示） ── -->
    <div v-if="loading && !images.length" class="skeleton shimmer box" />
    <div v-else-if="images.length" class="card flush toolbar-card list-card">
      <div class="card-toolbar">
        <span class="count">共 {{ images.length }} 个镜像</span>
        <span class="spacer" />
        <button class="btn-primary" :disabled="!canManage"
          :title="canManage ? '从 registry 拉取 / 更新镜像（docker pull）' : '需要 container.manage 权限'" @click="openPull()">
          <Icon name="download" :size="14" /> 拉取 / 更新镜像
        </button>
      </div>
      <div class="t-scroll">
        <table class="fixed" v-table-nav>
          <!-- 列宽与容器表同范式；前缀独立（w-i*）。镜像 ID 列次要，窄屏隐藏。 -->
          <colgroup>
            <col class="w-irepo" /><col class="w-itag" /><col class="w-iid" /><col class="w-isize" /><col class="w-itime" /><col class="w-iacts" />
          </colgroup>
          <thead>
            <tr>
              <SortTh label="仓库" :active="isSorted('repository')" :dir="sortDir" @sort="toggleSort('repository')" />
              <SortTh label="标签" :active="isSorted('tag')" :dir="sortDir" @sort="toggleSort('tag')" />
              <SortTh class="col-opt" label="镜像 ID" :active="isSorted('id')" :dir="sortDir" @sort="toggleSort('id')" />
              <SortTh label="体积" :active="isSorted('size')" :dir="sortDir" @sort="toggleSort('size')" />
              <SortTh label="创建时间" :active="isSorted('created')" :dir="sortDir" @sort="toggleSort('created')" />
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="i in pageRows" :key="i.id + i.tag">
              <td class="mono ellipsis-col" :title="i.repository">{{ i.repository }}</td>
              <td><span class="badge">{{ i.tag }}</span></td>
              <td class="mono dim col-opt" :title="i.id">{{ shortId(i.id) }}</td>
              <td>{{ i.size }}</td>
              <td class="dim">{{ i.created }}</td>
              <td class="nowrap">
                <!-- 宽屏「图标 + 文字」，≤1400 由 main.css 的 .tool-label 统一收成纯图标；
                     收字后 aria-label（短名）+ title（含镜像全名）保留可辨识性。 -->
                <button class="btn-ghost btn-sm" :disabled="!canManage || isActing(imageRef(i)) || isDangling(i)"
                  :title="isDangling(i) ? '悬空镜像没有 repo:tag，无法按名拉取' : `拉取 / 更新 ${imageRef(i)}`"
                  aria-label="拉取 / 更新" @click="openPull(imageRef(i))">
                  <Icon name="download" :size="13" /><span class="tool-label">拉取</span>
                </button>
                <button class="btn-ghost btn-sm" :disabled="!canManage || isDangling(i)"
                  :title="isDangling(i) ? '悬空镜像无法创建容器' : `用 ${imageRef(i)} 创建容器（docker create）`"
                  aria-label="创建容器" @click="openCreate(i)">
                  <Icon name="plus" :size="13" /><span class="tool-label">创建容器</span>
                </button>
                <button class="btn-ghost btn-sm danger" :disabled="!canManage || isActing(imageRef(i))"
                  title="删除本地镜像（docker rmi，不带 -f；被容器引用会失败）"
                  aria-label="删除镜像" @click="delTarget = i">
                  <Icon name="trash" :size="13" /><span class="tool-label">删除</span>
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <TablePager :total="total" :page="page" :size="size" :page-count="pageCount"
        @update:page="gotoPage" @update:size="changeSize" />
    </div>
    <EmptyState v-else-if="!loading" title="暂无镜像" hint="该 Docker 守护进程上没有任何镜像。">
    </EmptyState>

    <!-- ── 常用镜像（内置清单）：置于已拉取镜像下方，不依赖 images.length ── -->
    <div class="card flush popular-card">
      <div class="card-toolbar">
        <span class="count">常用镜像 · {{ POPULAR_IMAGES.length }} 个<HintTip
          :text="'清单内置在面板里、不联网校验：只给镜像名，不预置版本号（写死的 tag 会过时，点下去拉不到反而像面板坏了）。点「拉取」后在弹窗里确认或改写 tag，默认 latest。'"
          label="常用镜像说明" /></span>
        <span class="spacer" />
        <input class="filter" v-model="popularQ" type="search" autocomplete="off"
          placeholder="搜索名称 / 用途" aria-label="搜索常用镜像" />
      </div>

      <div class="popular-body">
        <div v-for="g in popularGroups" :key="g.key" class="pop-group">
          <h4 class="pop-cat">{{ g.label }}</h4>
          <div class="pop-grid">
            <div v-for="i in g.items" :key="i.ref" class="pop-item">
              <div class="pop-main">
                <div class="pop-title">
                  <b>{{ i.name }}</b>
                  <code class="pop-ref">{{ i.ref }}</code>
                  <span v-if="pulledRefs.has(i.ref)" class="pop-badge">已拉取</span>
                </div>
                <span class="pop-desc">{{ i.desc }}</span>
              </div>
              <button class="btn-ghost btn-sm" type="button" :disabled="!canManage"
                :title="canManage ? `拉取 ${i.ref}（tag 在弹窗里确认）` : '需要 container.manage 权限'"
                @click="openPull(i.ref)">拉取</button>
            </div>
          </div>
        </div>
        <p v-if="!popularGroups.length" class="pop-empty">没有匹配的常用镜像</p>
      </div>
    </div>

    <PullImageDialog :open="pullOpen" :busy="pullBusy" :preset="pullPreset"
      @confirm="onPull" @cancel="pullOpen = false" />

    <ConfirmDialog :open="!!delTarget" danger title="删除镜像"
      :detail="delDetail" confirm-word="删除" @confirm="doRemoveImage" @cancel="onDelCancel" />

    <CreateContainerDialog :open="createOpen" :busy="createBusy" :preset-image="createImage"
      @confirm="onCreated" @cancel="createOpen = false" />
  </div>
</template>

<style scoped>
/* 列宽必须留在本组件：scoped 的 `col.w-*` 只命中本文件模板里的 <col>，
   搬到父级会静默失效（表宽全变成 auto）。 */
col.w-irepo { width: auto; }
col.w-itag { width: 84px; }
col.w-iid { width: 112px; }
col.w-isize { width: 84px; }
col.w-itime { width: 226px; }
col.w-iacts { width: 250px; }   /* 3 个「图标+文字」按钮（拉取 / 创建容器 / 删除）≈247px */
/* ≤1400 由全局 .tool-label 收字：3×29 + 2×6 + 26 = 125，取 130。 */
@media (max-width: 1400px) {
  col.w-iacts { width: 130px; }
}

/* ── 常用镜像 ── */
/* 整页定高（.list-fill）：上方「已拉取镜像」列表卡吃满剩余高度（卡内 .t-scroll 自滚、
   分页条贴底），下方常用镜像卡最多占 38vh、超出部分内部自滚；flex-shrink:0 保证
   常用镜像区不被上方长列表压没。 */
.popular-card {
  margin-top: 14px;
  flex: 0 0 auto; min-height: 0; max-height: 38vh;
  display: flex; flex-direction: column; overflow: hidden;
}
.popular-card > .card-toolbar { flex: 0 0 auto; }
.popular-body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 4px 14px 12px; }
.pop-cat {
  margin: 12px 0 8px;
  font-size: var(--fs-12);
  font-weight: 500;
  color: var(--c-text-mute);
  letter-spacing: .02em;
}
.pop-grid {
  display: grid;
  /* auto-fill + minmax：窄屏自动降列，不必写媒体查询 */
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 8px;
}
.pop-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--c-border);
  border-radius: var(--radius-xs);
  background: var(--c-surface-2);
}
.pop-main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
.pop-title { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; min-width: 0; }
.pop-title b { font-size: var(--fs-13); color: var(--c-text); }
.pop-ref { font-family: var(--mono); font-size: var(--fs-12); color: var(--c-text-mute); }
/* 「已拉取」是状态标记，用中性色而非品牌色（品牌色留给操作） */
.pop-badge {
  font-size: var(--fs-12);
  padding: 0 5px;
  border-radius: var(--radius-chip);
  background: var(--bg-inset);
  color: var(--c-text-dim);
}
.pop-desc { font-size: var(--fs-12); color: var(--c-text-dim); }
.pop-empty { margin: 16px 0; text-align: center; color: var(--c-text-mute); font-size: var(--fs-13); }
.box { height: 260px; }
</style>
