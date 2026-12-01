/**
 * 站点表单「预演影响」接线守卫。
 * vue-tsc/build 不会发现按钮忘接 handler、或 handler 打到了 apply 真端点——
 * 两者都会正常编译，真机一点就真下发。判据指向本组件源码本身。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const SRC = readFileSync(new URL('./SiteFormDialog.vue', import.meta.url), 'utf8')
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
    const fn = functionBody(SCRIPT, 'previewChanges')
    expect(fn).toContain('API.sites.applyDryRun()')
    expect(fn).toContain('applyBody(form.value')
    // 若打到真 apply，用户点「预演」就会真的写盘、reload，属于最严重的一类接线错误
    expect(fn).not.toContain('API.sites.apply()')
  })

  it('按钮真的接了 previewChanges，且结果面板渲染 warnings 与「未做语法校验」', () => {
    expect(TEMPLATE).toMatch(/@click="previewChanges"/)
    expect(TEMPLATE).toContain('dryRun.warnings')
    expect(TEMPLATE).toContain('未做语法校验')
  })

  it('表单变化会清空旧预演，防止照着过期影响面做决定', () => {
    expect(SCRIPT).toMatch(/watch\(form,\s*\(\)\s*=>\s*\{\s*dryRun\.value = null/)
  })
})
