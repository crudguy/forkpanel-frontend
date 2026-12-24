/**
 * 站点表单「预演影响」接线守卫。
 * vue-tsc/build 不会发现按钮忘接 handler、或 handler 打到了 apply 真端点——
 * 两者都会正常编译，真机一点就真下发。判据指向本组件源码本身。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const SRC = readFileSync(new URL('./SiteFormDialog.vue', import.meta.url), 'utf8')
// 实际实现已抽到 useSiteDryRun：端点/载荷/作废规则指向真正实现处，
// 视图只检查「按钮接线」与「确实消费该 composable」。
const IMPL = readFileSync(new URL('../composables/useSiteDryRun.ts', import.meta.url), 'utf8')
  .replace(/^[ \t]*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
// 结果面板是纯展示子组件：影响面文案与「未做语法校验」的判据跟着它走，
// 视图只断言「确实把它挂在 dryRun 上」。
const PANEL = readFileSync(new URL('./SiteDryRunPanel.vue', import.meta.url), 'utf8')
  .replace(/<!--[\s\S]*?-->/g, '')
const SCRIPT = (() => {
  const end = SRC.indexOf('\n<template>')
  expect(end, '脚本段定位失败').toBeGreaterThan(0)
  return SRC.slice(0, end).replace(/^[ \t]*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
})()
const TEMPLATE = (() => {
  const a = SRC.indexOf('<template>')
  const b = SRC.lastIndexOf('</template>')
  expect(a, '模板段定位失败').toBeGreaterThan(0)
  expect(b, '模板段定位失败').toBeGreaterThan(a)
  return SRC.slice(a, b).replace(/<!--[\s\S]*?-->/g, '')
})()

function functionBody(src: string, name: string): string {
  const start = src.indexOf(`async function ${name}()`)
  expect(start, `找不到 ${name}`).toBeGreaterThan(-1)
  const open = src.indexOf('{', start)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  throw new Error(`${name} 花括号不配对`)
}

describe('SiteFormDialog · 变更预演必须打只读端点', () => {
  it('previewChanges 调 applyDryRun，且复用 applyBody 构造请求体', () => {
    const fn = functionBody(IMPL, 'preview')
    expect(fn).toContain('API.sites.applyDryRun()')
    expect(fn).toContain('applyBody(opts.form.value')
    // 若打到真 apply，用户点「预演」就会真的写盘、reload，属于最严重的一类接线错误
    expect(fn).not.toContain('API.sites.apply()')
    // 视图必须真的消费 composable，且按钮仍接同一个入口
    expect(SCRIPT).toContain('useSiteDryRun(')
    expect(SCRIPT).toContain('preview: previewChanges')
  })

  it('按钮真的接了 previewChanges，且结果面板渲染 warnings 与「未做语法校验」', () => {
    expect(TEMPLATE).toMatch(/@click="previewChanges"/)
    // 面板必须挂在真实结果上（漏了 :result 就永远不渲染，按钮点了像没反应）
    expect(TEMPLATE).toMatch(/<SiteDryRunPanel[^>]*:result="dryRun"/)
    expect(PANEL).toContain('result.warnings')
    expect(PANEL).toContain('未做语法校验')
  })

  it('表单变化会清空旧预演，防止照着过期影响面做决定', () => {
    expect(IMPL).toMatch(/watch\(opts\.form,\s*\(\)\s*=>\s*\{\s*result\.value = null/)
  })
})
