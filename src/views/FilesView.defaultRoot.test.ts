/**
 * 文件页「默认落点 = 白名单第一个目录」守卫。
 *
 * 背景（用户实测反馈）：「用户 1 只授权了 /home，但是现在打开文件，默认是 /
 * 导致没有权限」——`makeTab('/')` 写死根目录，而白名单是 `/home` 时 `/` 会被
 * `resolve_impl` 拒为 50001「路径超出允许范围」。用户一进来就撞红。
 *
 * 修法：`defaultRoot()` 返回白名单第一个目录；空=不限制目录（owner 默认态）⇒ `/`。
 *
 * 注意：多标签状态已抽到 useFileTabs。`defaultRoot` 仍留在视图（读 auth），
 * 但「初始 tab / 新建标签的落点」判据必须指向 composable 本体——否则抽离后
 * 守卫会因「视图里没有那段字符串」而误报，而它要防的故障依然存在。
 *
 * ⚠ 扫描式守卫纪律：**先断言「定义处恰好 N 处」再断言内容**。正则写错＝静默空转。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const SRC = readFileSync(new URL('./FilesView.vue', import.meta.url), 'utf8')
const TABS = readFileSync(new URL('../composables/useFileTabs.ts', import.meta.url), 'utf8')
const PATH = readFileSync(new URL('../composables/filePath.ts', import.meta.url), 'utf8')

const codeOnly = (s: string) => s.split('\n')
  .filter((line) => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*'))
  .join('\n')

describe('FilesView 默认落点', () => {
  it('defaultRoot 必须存在且取 allowed_roots 第一个（空则 /）', () => {
    // ① 先断言「恰好 1 处定义」
    const defs = SRC.match(/^function defaultRoot\(\): string \{$/gm) ?? []
    expect(defs, 'defaultRoot 定义处应恰好 1（0=失踪，>1=重复）').toHaveLength(1)

    // ② 抽出函数体（到下一个顶层 `}`）
    const start = SRC.indexOf('function defaultRoot(): string {')
    expect(start, '找不到 defaultRoot 起点').toBeGreaterThan(-1)
    const end = SRC.indexOf('\n}', start)
    const body = SRC.slice(start, end)
    // 必须读 auth.me?.allowed_roots
    expect(body, 'defaultRoot 必须读 allowed_roots').toMatch(/allowed_roots/)
    // 取值规则已抽到 filePath.defaultRootOf（纯函数，行为由 filePath.test.ts 覆盖）；
    // 这里钉住 defaultRoot 真的委托给它，且该函数仍取第一个、空白名单落 /。
    expect(body, 'defaultRoot 必须委托 defaultRootOf').toMatch(/defaultRootOf\(/)
    const defsPath = PATH.match(/^export function defaultRootOf\(roots: readonly string\[\]\): string \{$/gm) ?? []
    expect(defsPath, 'defaultRootOf 定义处应恰好 1（0=失踪，>1=重复）').toHaveLength(1)
    const pStart = PATH.indexOf('export function defaultRootOf(')
    const pBody = PATH.slice(pStart, PATH.indexOf('\n}', pStart))
    expect(pBody, 'defaultRootOf 必须取第一个').toMatch(/roots\[0\]/)
    expect(pBody, '空白名单必须落 /').toMatch(/\/'/)
  })

  it('makeTab 初始值必须走 defaultRoot()，不能写死 /', () => {
    // ① 先断言 makeTab **调用**恰好 2 处（初始 tab + 新建标签）。
    //    ⚠ 不能用 `makeTab\([^)]*\)` 直接数——会踩两个坑：
    //      a) 定义 `makeTab(path: string, id?: string)` 也被算上；
    //      b) 注释里解释性的 `makeTab('/')` 也被算上；
    //      c) `[^)]*` 遇到 `makeTab(defaultRoot())` 会在内层 `)` 就停，匹配被截断。
    //    解法：只数「不在 // 注释行」且「不是定义」的调用。
    const calls = codeOnly(TABS).match(/makeTab\([^)]*\)/g) ?? []
    const realCalls = calls.filter((c) => !c.includes('path: string'))
    expect(realCalls, 'makeTab 调用应恰好 2 处（初始 + 新建标签）').toHaveLength(2)

    // ② 初始 tab 那处必须是 defaultRoot()
    const initCalls = calls.filter((c) => c.includes('defaultRoot'))
    expect(initCalls, '初始 tab 必须走 defaultRoot()').toHaveLength(1)

    // ③ 新建标签必须先校验当前路径，非法才回落 defaultRoot
    const baseLine = TABS.split('\n').find((l) => l.includes('const base = opts.isAllowed('))
    expect(baseLine, '新建标签必须先判 isAllowed(activeTab.value.path)').toBeTruthy()
    expect(baseLine, '合法时沿用当前目录')
      .toMatch(/opts\.isAllowed\(activeTab\.value\.path\) \? activeTab\.value\.path/)
    expect(baseLine, '非法时回落默认授权根').toMatch(/: opts\.defaultRoot\(\)/)

    // ④ 负向：代码里不能有 makeTab('/') 这种写死根目录的
    expect(codeOnly(TABS), '代码里不得写死 makeTab(\'/\')').not.toMatch(/makeTab\('\/'\)/)
    expect(codeOnly(TABS), '代码里不得写死 makeTab("/")').not.toMatch(/makeTab\("\/"\)/)

    // ⑤ 视图必须把 auth 的 defaultRoot 真的接进 composable
    expect(SRC).toContain('useFileTabs({')
    expect(SRC).toMatch(/defaultRoot,\s*\n/)
  })

  it('负向对照：把 defaultRoot 退回写死 /，上面两条必须转红', () => {
    // 坏样本 1：defaultRoot 拿掉 allowed_roots 分支
    const bad1 = SRC.replace(
      /function defaultRoot\(\): string \{[\s\S]*?\n\}/,
      "function defaultRoot(): string { return '/' }"
    )
    // 坏样本是单行函数，不能按 `\n}` 抽体（会吞进下一个函数，造成假绿）。
    const body1 = bad1.split('\n').find((l) => l.startsWith('function defaultRoot('))
    expect(body1).not.toMatch(/allowed_roots/)
    expect(body1).not.toMatch(/roots\[0\]/)

    // 坏样本 2：初始 tab 退回 makeTab('/')
    const bad2 = TABS.replace(
      'const tabs = ref<FileTab[]>([makeTab(opts.defaultRoot())])',
      "const tabs = ref<FileTab[]>([makeTab('/')])"
    )
    expect(bad2).toMatch(/makeTab\('\/'\)/)
    const initCalls2 = (codeOnly(bad2).match(/makeTab\([^)]*\)/g) ?? [])
      .filter((c) => c.includes('defaultRoot'))
    expect(initCalls2).toHaveLength(0)

    // 坏样本 3：新建标签退回「无条件沿用当前路径」，③ 必须转红
    const bad3 = TABS.replace(
      /const base = opts\.isAllowed\(activeTab\.value\.path\) \? activeTab\.value\.path : opts\.defaultRoot\(\)/,
      'const base = activeTab.value.path'
    )
    const baseLine3 = bad3.split('\n').find((l) => l.includes('const base = opts.isAllowed('))
    expect(baseLine3, '坏样本必须让 ③ 找不到校验行').toBeUndefined()
  })
})
