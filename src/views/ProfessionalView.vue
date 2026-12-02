<script setup lang="ts">
/**
 * 专业监控页。
 * 与「主机监控(SystemView)」的分工：SystemView 看时间趋势（实时滚动 + 历史落盘），
 * 本页看**完整结构快照**——CPU 每核、负载 1/5/15、内存 + 交换明细、每挂载点磁盘、
 * 每网卡吞吐、进程数 + Top 进程。数据来自后端已采集的 SystemSnapshot，纯按需拉取，
 * 每 2 秒刷新快照（进程数随快照一并刷新；procfs 读取开销 <0.02ms，轮询极轻）。
 */
import { ref, onMounted, computed } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { CAP, fmtCapPair, fmtSize, type SystemSnapshot } from '@/api/types'
import MetricHeader, { type MetricItem } from '@/components/MetricHeader.vue'
import { cpuTone, usageTone } from '@/composables/metricTone'
import { usePolling } from '@/composables/usePolling'
import EmptyState from '@/components/EmptyState.vue'
import Icon from '@/components/Icon.vue'
import PageLayout from '@/components/PageLayout.vue'

const auth = useAuthStore()
const snap = ref<SystemSnapshot | null>(null)
const loading = ref(true)

// 配色：与主机监控页图例一致，彼此对比鲜明。
// B5 治理：统一引用 :root 的 --chart-* token（品牌橙退场为状态色，正常态数据色走中性/冷色）。
const C = {
  cpu: 'var(--chart-cpu)', mem: 'var(--chart-mem)', swap: 'var(--chart-swap)', disk: 'var(--chart-disk)',
  netIn: 'var(--chart-net-in)', netOut: 'var(--chart-net-out)', load: 'var(--chart-load)',
  danger: 'var(--chart-danger)', hot: 'var(--chart-hot)',
}

const perCore = computed<number[]>(() => snap.value?.cpu.per_core_pct ?? [])
/** realtime 顶层下发的核数：nano 档快照不下发每核数组（省内存），此时靠它兜底，
 *  否则负载会退回绝对数（那只是个数字，读者无法判断忙不忙）。 */
const rtCores = ref(0)
const cores = computed(() => perCore.value.length || rtCores.value)
const loads = computed<number[]>(() => {
  const c = snap.value?.cpu
  return [c?.load1 ?? 0, c?.load5 ?? 0, c?.load15 ?? 0]
})
const swapTotalKib = computed(() => snap.value?.mem.swap_total_kib ?? 0)
const swapUsedKib = computed(() => snap.value?.mem.swap_used_kib ?? 0)
const swapPct = computed(() => (swapTotalKib.value ? (swapUsedKib.value / swapTotalKib.value) * 100 : 0))
const swapActive = computed(() => swapTotalKib.value > 0)
const procCount = computed(() => snap.value?.proc_count ?? 0)

const diskRows = computed(() => (snap.value?.disks ?? []).map(d => ({
  mount: d.mount_point, device: d.device, fs: d.fs_type,
  pct: d.total_bytes ? (d.used_bytes / d.total_bytes) * 100 : 0,
  used: d.used_bytes, total: d.total_bytes, net: d.is_network_fs,
})))
const netRows = computed(() => (snap.value?.nets ?? [])
  .filter(n => n.iface !== 'lo')
  .map(n => ({ iface: n.iface, rx: n.rx_rate_bps, tx: n.tx_rate_bps })))

// 温度传感器：来自 /sys/class/hwmon；无 hwmon 的机器（多数虚拟机）为空，模板给 EmptyState
const tempRows = computed(() => (snap.value?.temps ?? []).map(t => ({
  chip: t.chip, label: t.label, celsius: t.celsius, critical: t.critical,
})))

// 内存明细（字节格式化后下发，避免模板算术）
const memUsedStr = computed(() => fmtSize((snap.value?.mem.used_kib ?? 0) * 1024))
const memAvailStr = computed(() => fmtSize((snap.value?.mem.available_kib ?? 0) * 1024))
const memBufStr = computed(() => fmtSize((snap.value?.mem.buffers_kib ?? 0) * 1024))
const memCacheStr = computed(() => fmtSize((snap.value?.mem.cached_kib ?? 0) * 1024))
const swapUsedStr = computed(() => fmtSize(swapUsedKib.value * 1024))
const swapTotalStr = computed(() => fmtSize(swapTotalKib.value * 1024))

function fmtMbps(bps: number): string { return (bps / 1e6).toFixed(2) }
function fmtPct(x: number): string { return x.toFixed(1) }
function coreColor(p: number): string { return p >= 85 ? C.danger : p >= 60 ? C.hot : C.cpu }
function loadColor(l: number): string {
  const r = cores.value ? l / cores.value : 0
  return r >= 1 ? C.danger : r >= 0.7 ? C.hot : C.load
}
function loadRatio(l: number): number {
  const r = cores.value ? l / cores.value : 0
  return Math.min(r / 2, 1) * 100 // 以 2×核心数为满刻度
}

/** 任何失败（含网络抖动）都落错误态并显式提示；轮询每 2 秒自动重试自愈 */
const snapError = ref('')

/** A2：顶端指标头改读面板**统一的采样序列**（与「实时趋势」页同一环形缓冲）——
    两页同一时刻读数一致；下方明细（每核 / 磁盘 / 网络 / 温度）仍为即时快照。 */
interface RingSample {
  ts: number; cpu: number
  mem_used_kib: number; mem_total_kib: number
  load1: number
  disk_used_bytes: number; disk_total_bytes: number
}
const hdr = ref<RingSample | null>(null)
async function loadHeader() {
  try {
    const r = await api.get<{ interval_ms: number; samples: RingSample[]; cpu_cores: number }>(
      API.metrics.realtime(), { params: { since: 60 } })
    rtCores.value = r?.cpu_cores ?? 0
    const last = r?.samples?.at(-1)
    if (last) hdr.value = last
  } catch { /* 头卡失败保留上一帧；明细不受影响 */ }
}

const hdrItems = computed<MetricItem[]>(() => {
  const h = hdr.value
  const memH = h && h.mem_total_kib ? (h.mem_used_kib / h.mem_total_kib * 100) : 0
  const diskH = h && h.disk_total_bytes ? (h.disk_used_bytes / h.disk_total_bytes * 100) : 0
  /** 负载占用 = load1 / 核数；核数未下发时不换算，宁可显示绝对数也不编占比 */
  const loadH = cores.value > 0 ? (h?.load1 ?? 0) / cores.value * 100 : 0
  return [
    { label: 'CPU', value: (h?.cpu ?? 0).toFixed(1), unit: '%',
      sub: `${cores.value} 核`,
      sub2: `剩余 ${(100 - (h?.cpu ?? 0)).toFixed(1)}%`,
      icon: 'cpu', tone: cpuTone(h?.cpu), progress: h?.cpu, shape: 'ring' },
    { label: '内存', value: memH.toFixed(1), unit: '%',
      sub: fmtCapPair((h?.mem_used_kib ?? 0) * 1024, (h?.mem_total_kib ?? 0) * 1024),
      sub2: `剩余 ${(100 - memH).toFixed(1)}%`,
      icon: 'disk', tone: usageTone(memH, 'cyan'), progress: memH, shape: 'ring' },
    { label: '负载', icon: 'gauge', ...(cores.value > 0
      ? { value: loadH.toFixed(1), unit: '%',
          sub: `${(h?.load1 ?? 0).toFixed(2)} / ${cores.value} 核`,
          tone: usageTone(loadH, 'load'), progress: loadH, shape: 'ring' as const }
      : { value: (h?.load1 ?? 0).toFixed(2), unit: '1m', tone: 'load' as const }) },
    { label: '磁盘', value: diskH.toFixed(1), unit: '%',
      sub: fmtCapPair(h?.disk_used_bytes ?? 0, h?.disk_total_bytes ?? 0),
      sub2: `剩余 ${(100 - diskH).toFixed(1)}%`,
      icon: 'database', tone: usageTone(diskH, 'ok'), progress: diskH, shape: 'ring' },
  ]
})

async function loadSnapshot() {
  try {
    snap.value = await api.get<SystemSnapshot>(API.metrics.snapshot())
    snapError.value = ''
  } catch (e) {
    // 任何失败都要落错误态：只认 10009 会把 403/500/网络错误渲染成「暂无快照」
    snapError.value = errorText(e)
  }
  finally { loading.value = false }
}
/** 每次轮询：快照明细 + 统一采样序列（头卡），两请求并行发出、互不阻塞 */
function tick() { void loadSnapshot(); void loadHeader() }

// 2s 一轮；隐藏暂停/回可见补拉交给 usePolling。
// 旧实现手写了 onVisibility + 两处 setInterval，注释里"恢复前先清旧句柄"
// 的坑是手写产物。
usePolling({ fn: tick, ms: 2000, enabled: () => auth.supported(CAP.METRICS_READ) && auth.can('system.view') })

onMounted(tick)
</script>

<template>
  <PageLayout>
    <p v-if="snapError" class="err" role="alert">{{ snapError }}<button class="btn-ghost btn-sm err-retry" type="button" @click="tick">重试</button></p>

    <div v-if="loading && !snap" class="card skeleton" style="height:280px" />
    <template v-else-if="snap">
      <!-- 顶部读数（A2）：与「实时趋势」页共用 MetricHeader + 同一采样序列；
           进程数移入采样注脚（来源仍为下方快照明细） -->
      <MetricHeader :items="hdrItems" :sampled-at="hdr?.ts ?? null"
        source-hint="顶端为面板采样序列的最新读数；下方每核 / 磁盘 / 网络 / 温度为打开瞬间的快照。">
        <template #extra>· 进程 {{ procCount }} 个</template>
      </MetricHeader>

      <!-- CPU 详情：每核 + 负载 -->
      <div class="sec-head"><Icon name="cpu" :size="16" /> CPU 使用率（每核）</div>
      <div class="card cpu-detail">
        <div class="cores">
          <div v-for="(p, i) in perCore" :key="i" class="core"
               :style="{ height: Math.max(2, p) + '%', background: coreColor(p) }"
               :title="`核 ${i}: ${fmtPct(p)}%`" />
        </div>
        <div class="core-axis"><span>0%</span><span>{{ cores }} 核</span><span>100%</span></div>
        <div class="load-row">
          <div class="load-item" v-for="(l, i) in loads" :key="i">
            <span class="lk">负载 {{ ['1m', '5m', '15m'][i] }}</span>
            <b :style="{ color: loadColor(l) }">{{ fmtPct(l) }}</b>
            <div class="prog"><div class="fill" :style="{ width: loadRatio(l) + '%', background: loadColor(l) }" /></div>
          </div>
        </div>
        <p class="sec-note">
          每核柱状为实时使用率；负载读数以核心数（{{ cores }}）为基准，≥1 表示饱和（红色警示）。
          每 2 秒刷新快照。
        </p>
      </div>

      <!-- 内存与交换 -->
      <div class="sec-head"><Icon name="disk" :size="16" /> 内存与交换</div>
      <div class="card mem-detail">
        <div class="kv">
          <div class="kvi"><span>已用</span><b>{{ memUsedStr }}</b></div>
          <div class="kvi"><span>可用</span><b>{{ memAvailStr }}</b></div>
          <div class="kvi"><span>buffers</span><b>{{ memBufStr }}</b></div>
          <div class="kvi"><span>cached</span><b>{{ memCacheStr }}</b></div>
        </div>
        <template v-if="swapActive">
          <div class="swap-head">
            <span>交换分区</span><b>{{ fmtPct(swapPct) }}%</b>
            <span class="dim">{{ swapUsedStr }} / {{ swapTotalStr }}</span>
          </div>
          <div class="prog"><div class="fill" :style="{ width: swapPct + '%', background: C.swap }" /></div>
        </template>
        <p v-else class="sec-note">未配置交换分区。</p>
      </div>

      <!-- 磁盘：每挂载点 -->
      <div class="sec-head"><Icon name="database" :size="16" /> 磁盘（每挂载点）</div>
      <div v-if="diskRows.length" class="cards-2">
        <div v-for="d in diskRows" :key="d.mount" class="card disk">
          <div class="disk-top">
            <span class="mount">{{ d.mount }}</span>
            <span v-if="d.net" class="badge warn">网络 FS</span>
          </div>
          <div class="disk-sub">{{ d.device }} · {{ d.fs }}</div>
          <div class="prog"><div class="fill" :style="{ width: d.pct + '%', background: d.net ? C.hot : C.disk }" /></div>
          <div class="disk-foot"><b>{{ fmtPct(d.pct) }}%</b><span class="dim">{{ fmtSize(d.used) }} / {{ fmtSize(d.total) }}</span></div>
        </div>
      </div>
      <!-- 空态放 grid 外（审计 U13）：作为 grid 子元素只占一列，排版破碎 -->
      <EmptyState v-else title="无磁盘数据" />

      <!-- 网络：每网卡 -->
      <div class="sec-head"><Icon name="network" :size="16" /> 网络吞吐（每网卡）</div>
      <div v-if="netRows.length" class="cards-2">
        <div v-for="n in netRows" :key="n.iface" class="card net">
          <div class="net-top"><span class="iface">{{ n.iface }}</span></div>
          <div class="net-row"><span class="lk" :style="{ color: C.netIn }">入站</span><b>{{ fmtMbps(n.rx) }} Mbps</b></div>
          <div class="prog"><div class="fill" :style="{ width: Math.min(100, (n.rx / 1e8) * 100) + '%', background: C.netIn }" /></div>
          <div class="net-row"><span class="lk" :style="{ color: C.netOut }">出站</span><b>{{ fmtMbps(n.tx) }} Mbps</b></div>
          <div class="prog"><div class="fill" :style="{ width: Math.min(100, (n.tx / 1e8) * 100) + '%', background: C.netOut }" /></div>
        </div>
      </div>
      <EmptyState v-else title="无网络接口" />

      <!-- 温度（hwmon） -->
      <div class="sec-head"><Icon name="cpu" :size="16" /> 温度传感器</div>
      <div v-if="tempRows.length" class="cards-2">
        <div v-for="t in tempRows" :key="t.chip + ':' + t.label" class="card temp">
          <div class="temp-top">
            <span class="tlabel">{{ t.label }}</span>
            <span class="chip-name">{{ t.chip }}</span>
          </div>
          <div class="temp-val" :style="{ color: t.critical ? C.danger : C.disk }">
            <b>{{ t.celsius.toFixed(1) }}</b><span class="unit">°C</span>
          </div>
          <div class="prog">
            <div class="fill" :style="{ width: Math.min(100, t.celsius) + '%', background: t.critical ? C.danger : C.disk }" />
          </div>
          <div v-if="t.critical" class="temp-warn">已达临界温度</div>
        </div>
      </div>
      <EmptyState v-else title="无温度传感器（本机无 /sys/class/hwmon）" />

    </template>
    <EmptyState v-else-if="!snapError" title="暂无快照数据" hint="采集由内部调度器驱动，稍候自动出现" />
  </PageLayout>
</template>

<style scoped>
.card.flush { padding: 0; overflow: hidden; }
/* 本页骨架刻意用**透明度脉冲**而非公共的 shimmer（.skeleton.shimmer）：
   .card skeleton 是 280px 的大块占位，shimmer 在这么大面积、低对比的区域
   反而不易读出「正在加载」，脉冲更明确。 */
.skeleton { animation: pulse 1.4s ease-in-out infinite; }
@keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: .55; } }

.sec-head { display: flex; align-items: center; gap: 8px; margin: 22px 2px 10px;
  font-size: var(--fs-15); font-weight: 600; color: var(--c-text); }
.sec-note { margin: 8px 2px 4px; font-size: var(--fs-12-5); line-height: 1.7; color: var(--c-text-dim); }
.dim { color: var(--c-text-mute); }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }

/* CPU 每核 + 负载 */
.cpu-detail { padding: 14px; }
.cores { display: flex; align-items: flex-end; gap: 3px; height: 96px; }
.core { flex: 1; min-width: 5px; border-radius: 3px 3px 0 0;
  transition: height .4s ease, background .4s; }
.core-axis { display: flex; justify-content: space-between; font-size: var(--fs-12);
  color: var(--c-text-mute); margin-top: 4px; }
.load-row { display: flex; gap: 14px; margin-top: 14px; }
.load-item { flex: 1; }
.lk { font-size: var(--fs-12); color: var(--c-text-dim); }
.load-item b { font-size: var(--fs-16); margin-left: 6px; }

/* 进度条（通用） */
.prog { height: 7px; border-radius: 999px; background: var(--c-border); overflow: hidden; margin-top: 5px; }
.prog > .fill { height: 100%; border-radius: 999px; transition: width .4s ease; }

/* 内存明细 */
.mem-detail { padding: 14px; }
.kv { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
.kvi { display: flex; flex-direction: column; gap: 3px; font-size: var(--fs-12); color: var(--c-text-dim); }
.kvi b { font-size: var(--fs-15); color: var(--c-text); }
.swap-head { display: flex; align-items: center; gap: 8px; margin: 12px 0 5px; font-size: var(--fs-13); }
.swap-head .dim { margin-left: auto; }

/* 磁盘 / 网络网格 */
.cards-2 { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; }
.disk, .net { padding: 13px; }
.disk-top, .net-top { display: flex; align-items: center; justify-content: space-between; }
.mount { font-weight: 600; font-size: var(--fs-14); word-break: break-all; }
.disk-sub { font-size: var(--fs-12); color: var(--c-text-mute); margin: 3px 0 9px; }
.disk-foot { display: flex; align-items: center; justify-content: space-between; margin-top: 7px; font-size: var(--fs-12); }
.disk-foot b { font-size: var(--fs-14); }
.net-top .iface { font-weight: 600; font-size: var(--fs-14); }
.net-row { display: flex; align-items: center; justify-content: space-between; margin-top: 8px; font-size: var(--fs-13); }
.net-row b { font-size: var(--fs-14); }
.temp { padding: 13px; }
.temp-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.temp-top .tlabel { font-weight: 600; font-size: var(--fs-14); }
.temp-top .chip-name { font-size: var(--fs-12); color: var(--c-text-mute); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.temp-val { margin-top: 8px; display: flex; align-items: baseline; gap: 3px; }
.temp-val b { font-size: var(--fs-26); font-weight: 650; line-height: 1; }
.temp-val .unit { font-size: var(--fs-13); opacity: .75; }
.temp-warn { margin-top: 6px; font-size: var(--fs-12); color: var(--c-danger); }
.badge.warn { color: var(--c-warn); background: var(--c-warn-bg); border-color: transparent; }

/* 进程表 */
table { width: 100%; border-collapse: collapse; }
/* 上下内边距走 --row-py（密度档）：本表与 ProcessesView 各抄了一份同样的规则，
   两处都写死会让密度切换对进程表失效（scoped 特异性 (0,1,1) 压过全局 th,td）。
   改一处要 grep 全仓一起改——同控件多份 CSS 必漂移。 */
th, td { padding: var(--row-py) 12px; text-align: left; font-size: var(--fs-13); border-bottom: 1px solid var(--c-border); }
th { color: var(--c-text-mute); font-weight: 600; }
td.num, th.num { text-align: right; }
tbody tr:hover { background: var(--c-hover); }

/* 窄屏：四列等分在 720px 下每列只剩 ~60px，数值（如 12.4 GB）被挤断行。
   降到两列，数值与标签各自都有余量。 */
@media (max-width: 720px) {
  .kv { grid-template-columns: repeat(2, 1fr); }
}
</style>
