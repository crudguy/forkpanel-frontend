/**
 * WAF 批量「预演影响」接线守卫。
 * 批量应用是一失败即停的串行写流程；预演按钮若误接 applyAll，点一下就会真改多站。
 * 站点签按职责拆分后，动作在 `useWafSites.ts`、按钮与结果面板在 `WafSiteTable.vue`，
 * 判据跟随实现所在文件，不靠全仓 grep。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const SCRIPT = readFileSync(new URL('../composables/useWafSites.ts', import.meta.url), 'utf8')
  .replace(/^[ \t]*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
const VIEW = readFileSync(new URL('./WafView.vue', import.meta.url), 'utf8')
const TABLE = readFileSync(new URL('../components/WafSiteTable.vue', import.meta.url), 'utf8')
const TEMPLATE = (() => {
  const a = TABLE.indexOf('<template>')
  const b = TABLE.lastIndexOf('</template>')
  expect(a, '模板段定位失败').toBeGreaterThan(0)
  expect(b, '模板段定位失败').toBeGreaterThan(a)
  return TABLE.slice(a, b).replace(/<!--[\s\S]*?-->/g, '')
})()

describe('WafView · 批量预演必须只读且共用 applyBody', () => {
  it('previewAll 打 applyDryRun，复用 applyBody，绝不调 apply', () => {
    const start = SCRIPT.indexOf('async function previewAll()')
    expect(start, '找不到 previewAll').toBeGreaterThan(-1)
    const next = SCRIPT.indexOf('\n  async function ', start + 10)
    const fn = SCRIPT.slice(start, next === -1 ? undefined : next)
    expect(fn).toContain('API.sites.applyDryRun()')
    expect(fn).toContain('applyBody(s, d)')
    expect(fn).not.toContain('API.sites.apply()')
  })

  it('按钮接的是 previewAll，且结果面板展示跨站冲突警告位', () => {
    expect(TEMPLATE).toMatch(/@click="emit\('preview-all'\)"/)
    expect(VIEW).toContain('@preview-all="previewAll"')
    expect(TEMPLATE).toContain('v-for="(w, i) in r.warnings"')
    expect(TEMPLATE).toContain('未做语法校验')
  })

  it('批量页不得把 validated=true 显示成通过', () => {
    expect(TEMPLATE).toContain('预演不应声称已校验')
  })
})
