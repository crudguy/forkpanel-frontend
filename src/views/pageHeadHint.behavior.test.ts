// @vitest-environment jsdom
/**
 * 帮助 / 目录与位置：页级说明按钮并入首行标题行，不得再单独占一行。
 *
 * 回归背景：两页曾把页级 HintTip 放进独立的右对齐 div，哪怕只有一个 15px 图标
 * 也撑出整行高度，把首卡/面板整体下推一行。这里真挂载验"没有独立 .help-tip /
 * .dirs-tip 行，且说明锚点确实落在首行 .sec-head 里"——DOM 结构变了测试就红。
 */
import { describe, it, expect, afterEach } from 'vitest'
import HelpView from './HelpView.vue'
import DirectoriesView from './DirectoriesView.vue'
import { API } from '@/api/endpoints'
import { HELP_DOCS_PATH } from '@/composables/helpContent'
import { mountView, type Mounted } from '@/test/mount'
import { fakeError } from '@/test/apiFake'

let m: Mounted | null = null
afterEach(() => { m?.cleanup(); m = null })

describe('页级说明按钮不单独占一行', () => {
  it('帮助页：说明锚点位于「常用操作」标题行内，无独立占位行', async () => {
    m = await mountView({
      component: HelpView,
      routes: { [HELP_DOCS_PATH]: fakeError(500, 50001, 'test') },
    })
    expect(m.host.querySelector('.help-tip'), '不得再有独立 .help-tip 行').toBeNull()
    const head = m.host.querySelector('.card .sec-head')
    expect(head, '首卡标题行应渲染').toBeTruthy()
    // 卡片自身的说明 + 原页级说明都收在这一行
    expect(head!.querySelectorAll('.hint-tip').length).toBe(2)
    m.fake.assertClean()
  })

  it('目录与位置页：说明锚点位于面板标题行内，无独立占位行', async () => {
    m = await mountView({
      component: DirectoriesView,
      routes: {
        [API.system.directories()]: { binary: '/usr/bin/panel', frontend_embedded: true, groups: [] },
      },
    })
    expect(m.host.querySelector('.dirs-tip'), '不得再有独立 .dirs-tip 行').toBeNull()
    const head = m.host.querySelector('.dirs-panel > .sec-head')
    expect(head, '面板标题行应渲染').toBeTruthy()
    const tips = head!.querySelectorAll('.hint-tip')
    expect(tips.length).toBe(1)
    // 锚点在标题之后（右侧行内），而不是面板外的前置兄弟块
    expect(head!.contains(tips[0])).toBe(true)
    m.fake.assertClean()
  })
})
