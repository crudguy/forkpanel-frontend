/**
 * 概览指标：overview 拉取 / SSE 合并 / 派生读数 / 卡片 / 告警。
 *
 * 从 DashboardView 抽出后，视图只保留「何时拉、何时连 SSE」的生命周期接线；
 * 所有格式化与阈值口径住在 `dashboardMetrics.ts`（纯函数，可单测）。
 *
 * 两条容易静默出错的规则：
 *  - SSE 是 overview 的**字段子集**，必须合并而非整体替换，否则 disk/net 等
 *    字段会被覆盖成 undefined（页面显示 0）；
 *  - CPU 首屏要与实时环形缓冲的末样本对齐，否则同 ts 下两个监控页读数不同。
 */
import { computed, ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import {
  alertsOf, cpuTextOf, diskPctOf, hotOf, loadPctOf, loadToneOf, memPctOf,
  overviewCards, coresOf, type Alert, type Overview,
} from './dashboardMetrics'
import type { MetricTone } from './metricTone'

export function useDashboardOverview() {
  const ov = ref<Overview | null>(null)
  /** 确定性失败（501/403）的显式提示；普通网络抖动静默重试（审计 F19） */
  const ovError = ref('')

  /**
   * 实时推送是 overview 的字段子集，必须「合并」而非整体替换——
   * 否则 SSE 不含的 disk/net/degraded 等字段会被覆盖成 undefined（进而显示 0）。
   */
  function apply(d: Partial<Overview>) {
    ov.value = { ...(ov.value || {}), ...d } as Overview
  }

  async function poll() {
    try {
      // CPU 是「区间使用率」而不是瞬时值：overview 每次 HTTP 请求现算一次快照，窗口＝
      // 距上一次 snapshot（通常是采集循环几十~几百毫秒前那次），而 SSE 推送与两个监控页
      // 用的是采集循环写进环形缓冲的整周期值。三者不同源 ⇒ 同一 ts 也会给出不同读数
      // （实测 51.14% vs 54.41%；负载抖动时更夸张：23.19% vs 72.80%）。
      // 首屏就把 CPU 对齐到环形缓冲末样本，之后 SSE 推送（同源自 ring）自然接续。
      // 后端已根治（0cb9c93：采集循环独占采样、overview 只读缓存），两者现为同源；
      // 这段覆盖保留作冗余兜底——旧后端或未合并他线 WIP 时仍能对齐，可随后端版本
      // 全面落地后再移除（届时 overview 与 realtime 末样本必然逐位相同）。
      const [r, rt] = await Promise.all([
        api.get<Overview>(API.system.overview()),
        api.get<{ samples?: { cpu?: number }[] }>(`${API.metrics.realtime()}?since=1`).catch(() => null),
      ])
      const s = rt?.samples
      const last = s && s.length ? s[s.length - 1] : null
      if (last && typeof last.cpu === 'number') r.cpu_pct = last.cpu
      apply(r)
      ovError.value = ''
    } catch (e) {
      // 任何拉取失败（能力未接入 10009 / 网络抖动 / 超时）都给出可重试的错误态，
      // 不再静默卡在骨架（审计 U-首屏错误态一致性）：此前非 isUnsupported 的失败会让
      // 5 张骨架永久停留、无任何提示与重试入口。errorText 已按码给出中文文案。
      ovError.value = errorText(e)
    }
  }

  const cpu = computed(() => cpuTextOf(ov.value))
  const memPct = computed(() => memPctOf(ov.value))
  const diskPct = computed(() => diskPctOf(ov.value))
  const cores = computed(() => coresOf(ov.value))
  const hasCores = computed(() => cores.value > 0)
  const loadPct = computed(() => loadPctOf(ov.value))
  const loadTone = computed<MetricTone>(() => loadToneOf(ov.value))
  const ovCards = computed(() => overviewCards(ov.value))
  const hot = computed(() => hotOf(Number(cpu.value), memPct.value))
  const alerts = computed<Alert[]>(() => alertsOf(Number(cpu.value), memPct.value))

  return {
    ov, ovError, apply, poll,
    cpu, memPct, diskPct, cores, hasCores, loadPct, loadTone,
    ovCards, hot, alerts,
  }
}
