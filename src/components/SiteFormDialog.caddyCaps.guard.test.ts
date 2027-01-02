/**
 * Caddy 8 类高级能力的「前端置灰 ↔ 后端实装」接线守卫。
 *
 * 后端 7 类已实装并过真机 caddy validate（见 panel-os 的
 * caddy_all_seven_features_combined_pass_real_validate），前端必须同步放开置灰；
 * 唯「WAF 限速」标准 caddy 无模块、仍须置灰。
 *
 * 为什么用源码守卫而不是挂载 DOM：这些字段的 disabled 绑定是 Vue 模板编译期决定的，
 * 拼错一个变量名（如仍写 isCaddy）时 vue-tsc / build 全绿、组件静默渲染成灰的。
 * 判据必须指向**被检查的那一行**：逐字段读出 `<xxx :disabled="...">` 的表达式并断言。
 *
 * ⚠ 先剔 HTML 注释再扫——注释里会提到「已放开置灰」等字样，整串 contains 会恒绿。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const SRC = readFileSync(new URL('./SiteFormDialog.vue', import.meta.url), 'utf8')
// 路由表（含 frontController 控件）已抽成 SiteRoutesEditor：判据指向真正渲染它的文件。
const ROUTES = readFileSync(new URL('./SiteRoutesEditor.vue', import.meta.url), 'utf8')
const TEMPLATE = (() => {
  const a = SRC.indexOf('<template>')
  const b = SRC.lastIndexOf('</template>')
  expect(a, '模板段定位失败').toBeGreaterThan(0)
  expect(b, '模板段定位失败').toBeGreaterThan(a)
  return SRC.slice(a, b).replace(/<!--[\s\S]*?-->/g, '')
})()

/**
 * 抓某个 `v-model="form.<field>"` 控件所在标签的 `:disabled` 表达式。
 * 控件可能跨多行，故从 `v-model` 命中点向前后扩到最近 `<` 与 `>`。
 */
function disabledOf(model: string): string {
  // 兼容 v-model / v-model.number / v-model.trim
  const re = new RegExp(`v-model(?:\\.\\w+)?="form\\.${model}"`)
  const m = re.exec(TEMPLATE)
  expect(m, `找不到 form.${model} 控件`).not.toBeNull()
  // 从 v-model 命中点起往后找 :disabled（可能在下一行），到标签的 '>' 为止；
  // 取紧随其后的第一个 :disabled 即为本控件的绑定。
  const tail = TEMPLATE.slice(m!.index, m!.index + 400)
  const d = /:disabled="([^"]*)"/.exec(tail)
  expect(d, `${model} 控件缺 :disabled 绑定`).not.toBeNull()
  return d![1]
}

describe('Caddy 7 类已实装能力：前端不得再置灰', () => {
  // 伪静态 preset / tls_profile / lb_policy / 超时三项 / 日志两项 / Basic Auth 三项
  const opened = [
    'rewritePreset', 'tlsProfile', 'lbPolicy',
    'proxyConnectTimeout', 'proxySendTimeout', 'proxyReadTimeout',
    'logAccess', 'logError', 'authBasic', 'authUser', 'authPass',
  ]
  for (const field of opened) {
    it(`form.${field} 的 disabled 不含 isCaddy（已实装，须放开）`, () => {
      const expr = disabledOf(field)
      expect(expr, `${field} 仍按 isCaddy 置灰，用户白白用不上已实装能力`).not.toContain('isCaddy')
      expect(expr, `${field} 仍受 webSupported 以外的不明条件约束`).toContain('webSupported')
    })
  }

  it('front_controller（r.frontController）不再按 isCaddy 置灰', () => {
    const idx = ROUTES.indexOf('v-model="r.frontController"')
    expect(idx, '找不到 frontController 控件').toBeGreaterThan(-1)
    const tag = ROUTES.slice(ROUTES.lastIndexOf('<', idx), ROUTES.indexOf('>', idx))
    expect(tag).not.toContain(':disabled="isCaddy"')
  })

  it('custom_conf 不再按 isCaddy 置灰（caddy 原生语法已透传）', () => {
    const expr = disabledOf('customConf')
    expect(expr).not.toContain('isCaddy')
  })
})

describe('WAF 限速：唯一未实装项，前端必须保持置灰', () => {
  for (const field of ['wafRate', 'wafBurst', 'wafConnMax', 'wafObserve']) {
    it(`form.${field} 的 disabled 仍含 isCaddy`, () => {
      expect(disabledOf(field), `${field} 放开置灰会让标准 caddy 用户配了就整站挂`).toContain('isCaddy')
    })
  }

  it('限速提示仍在，且说清「标准 Caddy 无 rate_limit」', () => {
    expect(TEMPLATE).toContain('限速不生效')
    expect(TEMPLATE).toContain('rate_limit')
  })
})

describe('useSiteCaps 的 caddyNoop 文案不再谎称「全部未实装」', () => {
  const caps = readFileSync(new URL('../composables/useSiteCaps.ts', import.meta.url), 'utf8')
  it('caddyNoop 按字段拆开说明（限速/并发/观察模式）', () => {
    const m = caps.match(/const caddyNoop = \{([\s\S]*?)\n  \}/)
    expect(m, '找不到 caddyNoop 定义').not.toBeNull()
    const body = m![1]
    expect(body).toContain('限速')
    expect(body).toContain('rate_limit')
    for (const key of ['rate:', 'connMax:', 'observe:']) {
      expect(body, `caddyNoop 缺字段 ${key}`).toContain(key)
    }
    expect(body).toContain('观察模式')
  })
})
