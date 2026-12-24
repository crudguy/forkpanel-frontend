/**
 * 概览指标：overview 拉取 / SSE 合并 / 派生读数 / 卡片 / 告警。
 *
 * 从 DashboardView 抽出后，视图只保留「何时拉、何时连 SSE」的生命周期接线；
 * 所有格式化与阈值口径住在 `dashboardMetrics.ts`（纯函数，可单测）。
 *
 * 两条容易静默出错的规则：
 *  - SSE 是 overview 的**字段子集**，必须合并而非整体替换，否则 disk/net 等
 *    字段会被覆盖成 undefined（页面显示 0）；
 *  - CPU 口径由后端保证同源（采集循环独占采样），前端不得再拉
 *    metrics/realtime 自己覆盖——那会让每轮多一条无用请求。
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
      // CPU 是「区间使用率」：后端 0cb9c93 起采集循环独占采样、overview 只读缓存，
      // 与 SSE / 两个监控页同源。此前每轮额外打一次 metrics/realtime 拿末样本覆盖，
      // 是给「旧后端」留的垫片——而 dist 由 rust-embed 内嵌进同一二进制，前后端永远
      // 同版本发布，不存在旧后端。垫片已删（每 10s 一条无用请求）。
      apply(await api.get<Overview>(API.system.overview()))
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
