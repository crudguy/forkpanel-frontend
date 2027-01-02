/**
 * WAF 策略模板表单的纯逻辑（从 WafView.vue 抽离）。
 *
 * 为什么单独一个模块：模板的 PATCH 是**全量替换**语义（缺省 = 默认，不是保留），
 * 所以「每次都送全字段」这条纪律必须可单测，而不是只写在视图注释里。视图保留
 * `tplForm` 这个 ref（模板里要 v-model），这里只提供默认值、回填与请求体装配。
 */
import type { UriRateRule, WafTemplate } from '@/api/types'
import { normalizeMethods, normalizeUriRules, showIps } from '@/composables/siteWaf'

/** 模板编辑表单：数值 / 名单以可编辑的字符串、数组形态存在。 */
export interface TplForm {
  name: string
  profile: string
  rate: number
  burst: number
  conn: number
  /** 空闲连接超时秒数（051）；0 = 不覆盖 */
  connIdle: number
  /** 路径限速规则（051）；空数组 = 未配置 */
  uriRules: UriRateRule[]
  /** 方法白名单（051）；空数组 = 按档位默认 */
  methods: string[]
  ipAllow: string
  ipDeny: string
}

/** 新建模板的默认值——单一事实源：视图里不再写第二份字面量。 */
export function emptyTplForm(): TplForm {
  return {
    name: '', profile: 'basic', rate: 0, burst: 0, conn: 0,
    connIdle: 0, uriRules: [], methods: [], ipAllow: '', ipDeny: '',
  }
}

/** 编辑态回填：IP 数组走 showIps（展示口径），与站点草稿同源。 */
export function tplFormOf(t: WafTemplate): TplForm {
  return {
    name: t.name,
    profile: t.waf_profile,
    rate: t.rate_per_sec,
    burst: t.burst,
    conn: t.conn_max ?? 0,
    connIdle: t.conn_idle_timeout ?? 0,
    uriRules: normalizeUriRules(t.uri_rate_rules),
    methods: normalizeMethods(t.method_allow),
    ipAllow: showIps(t.ip_allow ?? []),
    ipDeny: showIps(t.ip_deny ?? []),
  }
}

/**
 * 表单 → 创建 / PATCH 请求体。
 *
 * ⚠ PATCH 全量替换：**每一个字段都不能省**（name/profile/rate/burst/conn/空闲超时/
 * 路径规则/方法白名单/IP×2），否则后端会把省略项清成默认——用户以为只改了名字，
 * 实际限速、路径规则与 IP 名单被抹掉。数值空值按 0 提交（与后端"0 = 不限速/
 * 不限连接/不覆盖"一致）；名称在这里 trim，与按钮的 `:disabled="!tplForm.name.trim()"`
 * 同一判据；路径规则与方法名走与运行时相同的规范化，只换顺序不算改动。
 */
export function tplFormToBody(f: TplForm) {
  return {
    name: f.name.trim(),
    profile: f.profile,
    rate_per_sec: f.rate || 0,
    burst: f.burst || 0,
    conn_max: f.conn || 0,
    conn_idle_timeout: f.connIdle || 0,
    uri_rate_rules: normalizeUriRules(f.uriRules),
    method_allow: normalizeMethods(f.methods),
    ip_allow: f.ipAllow,
    ip_deny: f.ipDeny,
  }
}

/** 名称必填：与保存按钮的 disabled 判据同源，程序化调用也拦得住。 */
export function tplNameError(name: string): string {
  return name.trim() ? '' : '模板名不能为空'
}
