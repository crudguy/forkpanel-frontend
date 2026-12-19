/**
 * WAF 策略模板表单的纯逻辑（从 WafView.vue 抽离）。
 *
 * 为什么单独一个模块：模板的 PATCH 是**全量替换**语义（缺省 = 默认，不是保留），
 * 所以「每次都送全字段」这条纪律必须可单测，而不是只写在视图注释里。视图保留
 * `tplForm` 这个 ref（模板里要 v-model），这里只提供默认值、回填与请求体装配。
 */
import type { WafTemplate } from '@/api/types'
import { showIps } from '@/composables/siteWaf'

/** 模板编辑表单：数值与 IP 名单都以可编辑的字符串/数字形态存在。 */
export interface TplForm {
  name: string
  profile: string
  rate: number
  burst: number
  conn: number
  ipAllow: string
  ipDeny: string
}

/** 新建模板的默认值——单一事实源：视图里不再写第二份字面量。 */
export function emptyTplForm(): TplForm {
  return { name: '', profile: 'basic', rate: 0, burst: 0, conn: 0, ipAllow: '', ipDeny: '' }
}

/** 编辑态回填：IP 数组走 showIps（展示口径），与站点草稿同源。 */
export function tplFormOf(t: WafTemplate): TplForm {
  return {
    name: t.name,
    profile: t.waf_profile,
    rate: t.rate_per_sec,
    burst: t.burst,
    conn: t.conn_max ?? 0,
    ipAllow: showIps(t.ip_allow ?? []),
    ipDeny: showIps(t.ip_deny ?? []),
  }
}

/**
 * 表单 → 创建 / PATCH 请求体。
 *
 * ⚠ PATCH 全量替换：七个字段**一个都不能省**（name/profile/rate/burst/conn/IP×2），
 * 否则后端会把省略项清成默认——用户以为只改了名字，实际限速与 IP 名单被抹掉。
 * 数值空值按 0 提交（与后端"0 = 不限速/不限连接"一致）；名称在这里 trim，
 * 与按钮的 `:disabled="!tplForm.name.trim()"` 同一判据。
 */
export function tplFormToBody(f: TplForm) {
  return {
    name: f.name.trim(),
    profile: f.profile,
    rate_per_sec: f.rate || 0,
    burst: f.burst || 0,
    conn_max: f.conn || 0,
    ip_allow: f.ipAllow,
    ip_deny: f.ipDeny,
  }
}

/** 名称必填：与保存按钮的 disabled 判据同源，程序化调用也拦得住。 */
export function tplNameError(name: string): string {
  return name.trim() ? '' : '模板名不能为空'
}
