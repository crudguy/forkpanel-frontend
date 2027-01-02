/**
 * 应用新建/编辑弹窗从 AppsView 拆出后的**边界守卫**。
 *
 * 拆分契约：父级只负责「打开哪一个应用」+ 传入只读数据；表单回填 / 校验 /
 * 保存发起 / 分区导航 / 目录选择器全部由本组件自持。
 * vue-tsc / build / 一般单测都抓不到「回填职责被退回去」这类拆分回归——
 * 编译照样过，真机表现是点编辑弹窗要么拿到空表单、要么时序错乱。
 * 所以判据直接指向被检查的组件源码本身（与 SiteFormDialog.*.guard.test.ts 同纪律）。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const SRC = readFileSync(new URL('./AppFormDialog.vue', import.meta.url), 'utf8')
const VIEW = readFileSync(new URL('../views/AppsView.vue', import.meta.url), 'utf8')
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
const SCRIPT = stripComments(SRC.slice(0, SRC.indexOf('\n<template>')))
const TEMPLATE = stripComments(SRC.slice(SRC.indexOf('<template>'), SRC.lastIndexOf('</template>')))
const VIEW_SCRIPT = stripComments(VIEW.slice(0, VIEW.indexOf('\n<template>')))

/** 定位函数体（按花括号配对），避免断言整文件导致"注释里出现就算过"。 */
function fnBody(src: string, sig: string): string {
  const start = src.indexOf(sig)
  expect(start, `找不到函数 ${sig}`).toBeGreaterThan(-1)
  const open = src.indexOf('{', start)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  throw new Error(`${sig} 花括号不配对`)
}

describe('AppFormDialog · 表单初始化自持（拆分核心契约）', () => {
  it('watch(open) 打开时调 initForm，而不是父级调子组件方法', () => {
    const watcher = fnBody(SCRIPT, 'watch(() => props.open,')
    expect(watcher).toContain('initForm()')
    // 关闭时不得重置表单
    expect(watcher).toMatch(/if \(!v\)\s*return/)
  })

  it('initForm 编辑回填含全部关键字段，且不改名（name 是 systemd 单元片段）', () => {
    const body = fnBody(SCRIPT, 'function initForm()')
    for (const field of ['name', 'runtime', 'workdir', 'execStart', 'exec_start', 'runUser', 'port', 'domains', 'env']) {
      expect(body, `回填漏字段 ${field}`).toContain(field)
    }
    // 编辑态回填后仍走运行时预填（exec_start 为空的旧数据）
    expect(body).toContain('syncRuntimeDefaults()')
  })

  it('新建态默认选第一个非 custom 运行时，不用空运行时建应用', () => {
    const body = fnBody(SCRIPT, 'function initForm()')
    expect(body).toContain("r.key !== 'custom'")
    expect(body).toContain('emptyForm()')
  })

  it('父级只传数据与开关，不再自己构造表单（避免双份表单模型）', () => {
    // AppsView 不得再持有表单对象
    expect(VIEW_SCRIPT).not.toMatch(/\bform\.value\s*=/)
    expect(VIEW).toContain('<AppFormDialog')
    expect(VIEW).toMatch(/:app="editing"/)
  })
})

describe('AppFormDialog · 保存 / 浮层边界', () => {
  it('保存成功后 emit(saved) 让父级刷新列表，组件不自己拉列表', () => {
    expect(SCRIPT).toContain("emit('saved')")
    // 弹窗不得自己拉应用列表
    expect(SCRIPT).not.toMatch(/API\.apps\.list\(/)
  })

  it('浮层 Teleport 到 body，open 门控挂在 mask 根节点上', () => {
    expect(TEMPLATE).toContain('<Teleport to="body">')
    // 本组件只有「打开弹窗」这一个入口（不像 SiteFormDialog 有列表行入口），
    // v-if 挂在 mask 根上是正确形态：关闭时整块不渲染，打开时 Teleport 到 body
    // 避免被祖先 transform/backdrop-filter 裁切。判据用「同一标签同时含两者」，
    // 不用字符位置比较（同一行里 v-if 与 class 的先后没有语义）。
    expect(TEMPLATE).toMatch(/<div[^>]*v-if="open"[^>]*class="mask"|<div[^>]*class="mask"[^>]*v-if="open"/)
    expect(TEMPLATE).toContain('</Teleport>')
  })

  it('分区导航消费 useSectionNav，不另写一份本地状态', () => {
    expect(SCRIPT).toContain('useSectionNav(')
    expect(SCRIPT).toContain('sections: navSections')
    expect(TEMPLATE).toContain('v-for="s in navSections"')
  })
})
