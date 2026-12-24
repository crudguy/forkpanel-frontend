/**
 * 文件页三处交互的接线守卫（2026-12-24）：
 * ① 筛选框去掉放大镜图标；② 右键菜单承载复制/剪切/属性/复制路径；
 * ③ 路径栏可逐级点击、也可输入路径跳转。
 *
 * 与既有 FilesView 守卫同一口径：读被检查的那份源码做断言，不另写一份实现。
 * 先断言「存在且唯一」，再断言内容；负向样本证明判据不是恒真。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const SRC = readFileSync(new URL('./FilesView.vue', import.meta.url), 'utf8')
const MENU = readFileSync(new URL('../composables/useFileMenu.ts', import.meta.url), 'utf8')

describe('文件页 · 筛选框', () => {
  it('筛选框内不再有放大镜图标', () => {
    expect(SRC).not.toContain('<Icon name="search"')
    // 之前的放大镜是绝对定位装饰（.fsearch > .icon），去掉图标后这条样式必须一起删；
    // 剩下的 Icon 只有「清除筛选」的叉，属于按钮内容而非输入框装饰。
    expect(SRC).not.toContain('.fsearch > .icon')
    expect(SRC).toContain('.fsearch-in { padding: 7px 26px 7px 11px;')
  })
})

describe('文件页 · 路径栏', () => {
  it('显示态保留可点面包屑（逐级进入）', () => {
    const hits = SRC.match(/@click="goto\(c\.to\)"/g) ?? []
    expect(hits).toHaveLength(1)
  })

  it('可切换到输入框，回车提交、Esc 取消', () => {
    for (const needle of [
      'ref="pathInput"', 'aria-label="输入目录路径"',
      '@keydown.enter.prevent="commitPathEdit"', '@keydown.esc.prevent="cancelPathEdit"',
      'aria-label="输入路径"', 'useFilePathBar({',
    ]) expect(SRC, needle).toContain(needle)
  })
})

describe('文件页 · 右键菜单', () => {
  it('行与空白区都挂 contextmenu，且行内阻止冒泡', () => {
    expect(SRC).toContain('@contextmenu.prevent.stop="onRowContext($event, e)"')
    expect(SRC).toContain('@contextmenu="onPageContext"')
  })

  it('菜单是真正的 role=menu（haspopup 与面板同文件，读屏模型一致）', () => {
    expect(SRC).toContain('aria-haspopup="menu"')
    const panel = SRC.match(/<div v-if="menuOpen" ref="menuBox"[^>]*role="menu"[^>]*>/g) ?? []
    expect(panel, '菜单面板应带 role="menu"').toHaveLength(1)
    expect(panel[0]).toContain('aria-label=')
    expect((SRC.match(/role="menuitem"/g) ?? [])).toHaveLength(1)
    // Teleport 到 body：卡片有 backdrop-filter，不 Teleport 会被困在卡片盒子
    const tp = SRC.match(/<Teleport to="body">[\s\S]{0,400}?class="ctx-menu"/g) ?? []
    expect(tp.length).toBeGreaterThan(0)
  })

  it('触屏/键盘有「更多」入口（不能只靠右键）', () => {
    expect(SRC).toContain('aria-label="更多操作"')
    expect(SRC).toContain('openRowMenuFromButton($event, e)')
  })

  it('复制/剪切/属性/复制路径都接到实现上', () => {
    for (const needle of ['copyEntries(', 'cutEntries(', 'pasteEntries(', 'copyPaths(', '<FilePropertiesDialog']) {
      expect(SRC, needle).toContain(needle)
    }
    for (const id of ["'copy'", "'cut'", "'paste'", "'props'", "'copyPath'"]) {
      expect(MENU, id).toContain(id)
    }
  })

  it('负向对照：抽掉 role="menu"，上面对面板的断言必须转红', () => {
    const bad = SRC.replace('role="menu"', 'role="group"')
    const panel = bad.match(/<div v-if="menuOpen" ref="menuBox"[^>]*role="menu"[^>]*>/g) ?? []
    expect(panel).toHaveLength(0)
  })
})
