/**
 * 站点「变更预演」（从 SiteFormDialog 抽离）。
 *
 * 预演是只读影响面，不是「已校验通过」的承诺：表单一变，旧结果立刻作废——否则
 * 用户会照着过期的影响面做决定。抽出来后可直接测「变更即清空 / 失败可见 / 载荷
 * 带 includeCustomConf」三条。
 */
import { nextTick, ref, watch, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { applyBody, type SiteForm } from '@/composables/siteFormModel'

export interface SiteDryRunResult {
  name: string
  target: string
  domains_before: string[]
  domains_after: string[]
  root_before: string
  root_after: string
  kind_before: string
  kind_after: string
  waf_before: unknown
  waf_after: unknown
  actions: {
    write_conf: boolean
    delete_stale: string[]
    backup_manual: boolean
    reload_planned: boolean
    htpasswd_write: boolean
    dir_create: string[]
    db_upsert: boolean
    version_archive: boolean
  }
  warnings: string[]
  validated: boolean
  config_diff: boolean
  manual_skip: boolean
}

export function useSiteDryRun(opts: {
  form: Ref<SiteForm>
  /** owner 才允许把自定义片段纳入预演（与保存时的 includeCustomConf 同源） */
  isOwner: () => boolean
  /** 弹窗滚动容器 getter：结果/错误条在正文最底部，出结果后要滚过去，否则点了像没反应 */
  body?: () => HTMLElement | null
}) {
  const result = ref<SiteDryRunResult | null>(null)
  const busy = ref(false)
  const err = ref('')

  // 表单一变，刚才的影响面就不再可信：立刻清掉，避免用户照旧预演结果做决定。
  watch(opts.form, () => { result.value = null; err.value = '' }, { deep: true })

  async function preview() {
    err.value = ''
    result.value = null
    busy.value = true
    try {
      const name = opts.form.value.name.trim()
      const domains = opts.form.value.domains.split(/[,\s]+/).filter(Boolean)
      result.value = await api.post<SiteDryRunResult>(API.sites.applyDryRun(),
        applyBody(opts.form.value, {
          name, domains,
          regenerate: false,
          includeCustomConf: opts.isOwner(),
        }))
    } catch (e) { err.value = errorText(e) }
    finally {
      busy.value = false
      // 结果区在正文最底部且刚由 v-if 渲染：等 DOM 更新完再滚，成功/失败都定位到对应块
      await nextTick()
      const body = opts.body?.()
      const el = body?.querySelector<HTMLElement>('#dry-run-result, #dry-run-error')
      if (body && el) body.scrollTo({ top: Math.max(0, el.offsetTop - 14), behavior: 'smooth' })
    }
  }

  return { result, busy, err, preview }
}
