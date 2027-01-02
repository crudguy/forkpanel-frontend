/**
 * 站点编辑弹窗的分段导航（左侧 rail：点按滚动 / 滚动高亮 / 字段错误红点）。
 *
 * 段清单与「字段 → 所属段」映射是站点表单专有的数据，搬到此处后 SiteFormDialog
 * 只保留 ref 与调用。段名必须**如实**对应段内实际内容（名字与内容不符，找东西
 * 只能靠猜）；新增字段记得同步 SITE_FIELD_SEC，否则字段错误不会在 rail 亮红点。
 *
 * `open` 传 getter：只有打开弹窗时才 `resetTop()`（从第一段顶部开始），
 * 关闭过程中不滚动。
 */
import { nextTick, watch, type Ref } from 'vue'
import { useSectionNav } from '@/composables/useSectionNav'

export const SITE_SECTIONS = [
  { id: 'sec-basic', label: '基础' },
  { id: 'sec-routing', label: '路由与后端' },
  { id: 'sec-secure', label: '安全与高级' },
  { id: 'sec-ops', label: '日志 · 证书 · 原文' },
] as const

/** 表单字段 → 所属分区。仅用于把字段级错误映射回导航 rail（见 secErrs）。 */
export const SITE_FIELD_SEC: Record<string, string> = {
  name: 'sec-basic', domains: 'sec-basic', root: 'sec-basic',
  upstreams: 'sec-routing', fpm: 'sec-routing',
  redirectTarget: 'sec-routing', redirectCode: 'sec-routing', routes: 'sec-routing',
  wafProfile: 'sec-secure', wafRate: 'sec-secure', wafBurst: 'sec-secure', wafConnMax: 'sec-secure',
  customConf: 'sec-secure', authUser: 'sec-secure', authPass: 'sec-secure',
  certId: 'sec-ops',
}

export function useSiteSectionNav(opts: {
  open: () => boolean
  body: Ref<HTMLElement | null>
  fieldErrs: Ref<Record<string, string>>
}) {
  const nav = useSectionNav({
    body: opts.body,
    sections: SITE_SECTIONS,
    fieldErrs: opts.fieldErrs,
    fieldSection: (k) => SITE_FIELD_SEC[k] ?? '',
  })
  watch(opts.open, (v) => {
    if (!v) return
    nextTick(() => nav.resetTop())
  })
  return { ...nav, navSections: SITE_SECTIONS }
}
