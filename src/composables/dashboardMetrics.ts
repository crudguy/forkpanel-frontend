/**
 * 概览指标卡的纯逻辑（从 DashboardView 抽出）。
 *
 * 这些是「同一个数在卡片、悬浮详情、告警条里必须一致」的口径：
 *  - 负载的颜色与详情阈值都按 `load1 / 核数` 的占比算，不能一处用百分比、
 *    一处写死绝对数（`load≥2/≥4` 在 2 核机与 16 核机上含义完全不同）；
 *  - 内存 / 磁盘的 90% / 95% 分档只在这里写一份；
 *  - 解构出纯函数后可单测，不必挂载整个 Dashboard 才能验证浮层文案。
 */
import { fmtCapPair } from '@/api/types'
import type { MetricItem } from '@/components/MetricHeader.vue'
import {
  cpuTone, usageTone, TONE_DANGER_PCT, TONE_HOT_PCT, type MetricTone,
} from '@/composables/metricTone'

/** 对应后端 `OverviewResp`（routes/system.rs::overview）。 */
export interface Overview {
  ts: number
  uptime_sec: number
  cpu_pct: number
  /** 逻辑 CPU 数：负载是绝对数，没有它就画不出占比 */
  cpu_cores: number
  mem_used_kib: number
  mem_total_kib: number
  load1: number
  disks: number
  disk_used_bytes: number
  disk_total_bytes: number
  net_in_bps: number
  net_out_bps: number
  /** nano | small | standard */
  tier: string
  /** 采样已降频（低配保护），UI 需提示 */
  degraded: boolean
  /** 公网出口 IP（panel init 探测一次写入；未探测到为 null，仅展示） */
  public_ip: string | null
}

/** 概览卡额外带 `sub2`（第二副行），MetricItem 本身不声明它（其余页面不用）。 */
export type DashboardCard = MetricItem & { sub2?: string }

export interface TipRow { k: string; v: string }
export interface TipDetail { rows: TipRow[]; status: string; tone: MetricTone }
export interface Alert { level: 'danger' | 'warn'; message: string }

const TONE_LABEL: Record<string, string> = {
  primary: '正常', cyan: '正常', ok: '正常', load: '正常', neutral: '正常',
  hot: '偏高', warn: '警告', danger: '危险',
}

/** 网络速率：≥1 Mbps 用 Mbps，否则 Kbps（十进制，网络口径正确）。 */
export function fmtNet(bps?: number): string {
  const m = (bps ?? 0) / 1e6
  return m >= 1 ? m.toFixed(1) + ' Mbps' : ((bps ?? 0) / 1e3).toFixed(0) + ' Kbps'
}

/**
 * 进程 RSS 专用：整数 MiB 分档，与 api/types.ts 的 fmtKib（三档、保留一位小数）
 * 口径不同，Q-12 已裁决不为了去重硬合并——只把十进制标签换成 IEC。
 */
export function fmtMem(kib: number): string {
  const mb = kib / 1024
  return mb >= 1024 ? (mb / 1024).toFixed(1) + ' GiB' : mb.toFixed(0) + ' MiB'
}

export function cpuTextOf(o: Overview | null): string {
  return o ? (o.cpu_pct ?? 0).toFixed(1) : '0'
}

export function memPctOf(o: Overview | null): number {
  return o && o.mem_total_kib ? (o.mem_used_kib / o.mem_total_kib * 100) : 0
}

export function diskPctOf(o: Overview | null): number {
  return o && o.disk_total_bytes ? ((o.disk_used_bytes ?? 0) / o.disk_total_bytes * 100) : 0
}

export function coresOf(o: Overview | null): number {
  return o?.cpu_cores ?? 0
}

/** 负载没有分母就只是一串绝对数：`load1 / 核数` 才是「排队压力占多少」。 */
export function loadPctOf(o: Overview | null): number {
  const c = coresOf(o)
  return c > 0 ? (o?.load1 ?? 0) / c * 100 : 0
}

/** 负载色按占比走：同样的 load=3 在 2 核机上已过载、在 16 核机上很闲。 */
export function loadToneOf(o: Overview | null): MetricTone {
  return usageTone(loadPctOf(o), 'load')
}

/**
 * 顶端指标卡（B7）：数值与单位分行呈现，长复合值走「副行」——
 * 此前整串塞进 value，在 5 列窄卡里折行、基线参差。
 *
 * 环内是占用率；副行两行：第一行绝对量（CPU 核数 / 内存磁盘已用+总量），
 * 第二行保留剩余百分比。`8.5/15.6 GiB` 66.7px 刚好放下——斜杠两侧不能加空格。
 */
export function overviewCards(o: Overview | null): DashboardCard[] {
  const cpu = cpuTextOf(o)
  const memPct = memPctOf(o)
  const diskPct = diskPctOf(o)
  const cores = coresOf(o)
  const loadPct = loadPctOf(o)
  const loadTone = loadToneOf(o)
  return [
    { id: 'cpu', label: 'CPU', value: cpu, unit: '%',
      sub: `${o?.cpu_cores ?? 0} 核`,
      sub2: `剩余 ${(100 - Number(cpu)).toFixed(1)}%`,
      icon: 'cpu', tone: cpuTone(Number(cpu)), progress: Number(cpu), shape: 'ring' },
    { id: 'mem', label: '内存', value: memPct.toFixed(1), unit: '%',
      sub: fmtCapPair((o?.mem_used_kib ?? 0) * 1024, (o?.mem_total_kib ?? 0) * 1024),
      sub2: `剩余 ${(100 - memPct).toFixed(1)}%`,
      icon: 'server', tone: usageTone(memPct, 'cyan'), progress: memPct, shape: 'ring' },
    { id: 'disk', label: '磁盘', value: diskPct.toFixed(1), unit: '%',
      sub: fmtCapPair(o?.disk_used_bytes ?? 0, o?.disk_total_bytes ?? 0),
      sub2: `剩余 ${(100 - diskPct).toFixed(1)}%`,
      icon: 'disk', tone: usageTone(diskPct, 'ok'), progress: diskPct, shape: 'ring' },
    { id: 'load', label: '负载', ...(cores > 0
      ? { value: loadPct.toFixed(1), unit: '%',
          sub: `${(o?.load1 ?? 0).toFixed(2)} / ${cores} 核`,
          tone: loadTone, progress: loadPct, shape: 'ring' as const }
      : { value: (o?.load1 ?? 0).toFixed(2), unit: '1m',
          sub: '1 分钟均值', tone: loadTone }),
      icon: 'bolt' },
    { id: 'net', label: '网络', value: `↓ ${fmtNet(o?.net_in_bps)}`,
      sub: `↑ ${fmtNet(o?.net_out_bps)}`, icon: 'network', tone: 'cyan' },
  ]
}

/**
 * 各指标卡的悬浮详情；数据缺失（ov 未到）时返回 null，不弹浮层。
 *
 * `pollingMode` 只影响「刷新方式」那行文案，由调用方注入（与 auth store 解耦）。
 */
export function cardDetailFor(
  o: Overview | null,
  id?: string,
  pollingMode = false,
): TipDetail | null {
  if (!o) return null
  switch (id) {
    case 'cpu': {
      const cpu = cpuTextOf(o)
      return {
        rows: [
          { k: '实时使用率', v: `${cpu} %` },
          { k: '采样口径', v: '采集循环整周期均值' },
          { k: '刷新方式', v: pollingMode ? '每 10s 轮询' : 'SSE 实时推送' },
        ],
        status: TONE_LABEL[cpuTone(Number(cpu))] ?? '正常',
        tone: cpuTone(Number(cpu)),
      }
    }
    case 'mem': {
      const pct = memPctOf(o)
      return {
        rows: [
          { k: '已用内存', v: `${((o.mem_used_kib ?? 0) / 1048576).toFixed(1)} GiB` },
          { k: '总内存', v: `${((o.mem_total_kib ?? 0) / 1048576).toFixed(1)} GiB` },
          { k: '使用率', v: `${pct.toFixed(1)} %` },
        ],
        status: pct >= 95 ? '危险' : pct >= 90 ? '警告' : '正常',
        tone: pct >= 95 ? 'danger' : pct >= 90 ? 'warn' : 'cyan',
      }
    }
    case 'disk': {
      const totalG = o.disk_total_bytes / 1073741824
      const usedG = o.disk_used_bytes / 1073741824
      const tb = totalG >= 1024
      const du = tb ? 1024 : 1
      const dUnit = tb ? 'TiB' : 'GiB'
      const pct = diskPctOf(o)
      return {
        rows: [
          { k: '已用空间', v: `${(usedG / du).toFixed(1)} ${dUnit}` },
          { k: '总空间', v: `${(totalG / du).toFixed(1)} ${dUnit}` },
          { k: '使用率', v: `${pct.toFixed(1)} %` },
          { k: '磁盘数量', v: `${o.disks}` },
        ],
        status: pct >= 95 ? '危险' : pct >= 90 ? '警告' : '正常',
        tone: pct >= 95 ? 'danger' : pct >= 90 ? 'warn' : 'ok',
      }
    }
    case 'load': {
      // 阈值必须与卡片上色同源：卡片按 loadPct = load1/核数 上色，刻度就是「核数的
      // 60% / 85%」。这里原写死绝对数 ≥2 / ≥4，于是 2 核机 load1=1.3（已转橙）时
      // 浮层还说没到偏高、16 核机 load1=9（仍紫）时浮层说已高负载——同一张卡两个口径。
      const l = o.load1 ?? 0
      const c = coresOf(o)
      const at = (pct: number) => c > 0 ? `≥ ${(c * pct / 100).toFixed(1)}` : '—'
      const tone = loadToneOf(o)
      return {
        rows: [
          { k: '1 分钟负载', v: l.toFixed(2) },
          { k: `偏高（${TONE_HOT_PCT}% 核数）`, v: at(TONE_HOT_PCT) },
          { k: `危险（${TONE_DANGER_PCT}% 核数）`, v: at(TONE_DANGER_PCT) },
          { k: '说明', v: '反映 CPU / IO 排队强度' },
        ],
        status: TONE_LABEL[tone] ?? '正常',
        tone,
      }
    }
    case 'net':
      return {
        rows: [
          { k: '下行速率', v: fmtNet(o.net_in_bps) },
          { k: '上行速率', v: fmtNet(o.net_out_bps) },
          { k: '口径', v: '实时吞吐（瞬时）' },
          { k: '刷新方式', v: pollingMode ? '每 10s 轮询' : 'SSE 实时推送' },
        ],
        status: '正常',
        tone: 'cyan',
      }
    default:
      return null
  }
}

/**
 * 告警条目。**此前是从 `ov.alerts` 取的，但后端 OverviewResp 从不返回该字段**
 * （已核对 routes/system.rs），所以这个卡片永远显示"无活跃告警"——一个
 * 看起来有、实则恒为空的区块。后端暂无告警聚合接口，故按已有指标在前端
 * 生成：判据与 `hotOf` 一致，只是把阈值写明便于后续替换为真接口。
 */
export function alertsOf(cpuPct: number, memPct: number): Alert[] {
  const out: Alert[] = []
  if (cpuPct >= 95) out.push({ level: 'danger', message: `CPU 占用 ${cpuPct.toFixed(1)}%，持续高位` })
  else if (cpuPct >= 85) out.push({ level: 'warn', message: `CPU 占用 ${cpuPct.toFixed(1)}%` })
  if (memPct >= 95) out.push({ level: 'danger', message: `内存占用 ${memPct.toFixed(1)}%，接近耗尽` })
  else if (memPct >= 90) out.push({ level: 'warn', message: `内存占用 ${memPct.toFixed(1)}%` })
  return out
}

/** 救火捷径的触发条件：CPU / 内存冲高时，下一个动作几乎必然是「谁在吃资源」。 */
export function hotOf(cpuPct: number, memPct: number): boolean {
  return cpuPct >= 85 || memPct >= 90
}
