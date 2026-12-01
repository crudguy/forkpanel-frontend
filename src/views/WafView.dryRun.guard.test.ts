/**
 * WAF 批量「预演影响」接线守卫。
 * 批量应用是一失败即停的串行写流程；预演按钮若误接 applyAll，点一下就会真改多站。
 * 判据指向 WafView.vue 的脚本与模板，不靠全仓 grep。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const SRC = readFileSync(new URL('./WafView.vue', import.meta.url), 'utf8')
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

describe('WafView · 批量预演必须只读且共用 applyBody', () => {
  it('previewAll 打 applyDryRun，复用 applyBody，绝不调 apply', () => {
    const start = SCRIPT.indexOf('async function previewAll()')
    expect(start, '找不到 previewAll').toBeGreaterThan(-1)
    const fn = SCRIPT.slice(start, SCRIPT.indexOf('\nasync function ', start + 10) === -1
      ? undefined : SCRIPT.indexOf('\nasync function ', start + 10))
    expect(fn).toContain('API.sites.applyDryRun()')
    expect(fn).toContain('applyBody(s, d)')
    expect(fn).not.toContain('API.sites.apply()')
  })

  it('按钮接的是 previewAll，且结果面板展示跨站冲突警告位', () => {
    expect(TEMPLATE).toMatch(/@click="previewAll"/)
    expect(TEMPLATE).toContain('v-for="(w, i) in r.warnings"')
    expect(TEMPLATE).toContain('未做语法校验')
  })

  it('批量页不得把 validated=true 显示成通过', () => {
    expect(TEMPLATE).toContain('预演不应声称已校验')
  })
})
