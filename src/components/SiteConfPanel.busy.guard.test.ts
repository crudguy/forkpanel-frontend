/**
 * SiteConfPanel 的 busy prop 接线守卫。
 *
 * 背景：父组件传 `:busy="busy"`（父级正在保存/删除站点时的全局忙碌态），
 * 但子组件曾全程不读 props.busy——按钮只用自身 confBusy，父级忙碌时仍能点
 * 「保存配置/回滚」，造成并发写冲突。这是"定义了 prop、接线断了"的假控制：
 * vue-tsc / build / 其余单测全绿，静默渲染成可点。
 *
 * 为什么用源码守卫而非挂载 DOM：disabled 绑定是 Vue 模板编译期决定的，
 * 拼错变量名不会报错只会静默失效。判据必须指向被检查的那一行（模板里的
 * :disabled 表达式），并先剔 HTML 注释——注释里会提到 busy 字样，整串
 * contains 会恒绿。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const SRC = readFileSync(new URL('./SiteConfPanel.vue', import.meta.url), 'utf8')
const TEMPLATE = (() => {
  const a = SRC.indexOf('<template>')
  const b = SRC.lastIndexOf('</template>')
  expect(a, '模板段定位失败').toBeGreaterThan(0)
  expect(b, '模板段定位失败').toBeGreaterThan(a)
  return SRC.slice(a, b).replace(/<!--[\s\S]*?-->/g, '')
})()

// 从 prop 定义处取名字，避免守卫和测试各写一份字符串漂移。
const BUSY_PROP = /busy:\s*boolean/.test(SRC) ? 'busy' : ''

describe('SiteConfPanel busy prop 确实接线到动作按钮', () => {
  it('busy prop 仍在定义（防测试自身过时）', () => {
    expect(BUSY_PROP).toBe('busy')
  })

  it('5 动作按钮的 confBusy 禁用链都以父级 busy 开头（父级忙碌时连带禁用）', () => {
    // 先断言定义处数量：模板里应恰好有 5 处 confBusy 禁用表达式。
    // 逐条检查 startsWith——覆盖全屏/重生成/保存/回滚等每个动作，
    // 只给一个按钮接线的半吊子修复会在缺的那条上判红。
    const all = [...TEMPLATE.matchAll(/:disabled="([^"]*\bconfBusy\b[^"]*)"/g)].map((m) => m[1])
    expect(all.length, '扫描塌成 0 时绝不能当作通过').toBe(5)
    for (const expr of all) {
      expect(expr.startsWith('busy ||'), `禁用链未以 busy 开头：${expr}`).toBe(true)
    }
  })
})
