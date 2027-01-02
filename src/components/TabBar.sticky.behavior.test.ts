// @vitest-environment jsdom
/**
 * TabBar 吸顶开关的真挂载守卫。
 *
 * 长内容页（主机监控 / 日志 / 任务 / 安全中心）滚动时，Tab 要吸在顶栏下方，
 * 否则用户滚到中部想知道"在哪个 Tab / 想切换"都得滚回顶部。sticky 是显式
 * prop、默认关——整页定高页（容器/服务/WAF）自身不滚，Tab 本就不动。
 *
 * 这里钉"开/关是否真的落到根节点的 class"（这是样式能否生效的开关）；
 * jsdom 不注入 scoped CSS，position/top/z-index 的实际视口效果由 CDP 真机几何
 * 验证（sticky.mjs：滚动后 .tabs.top==topbar 底边、position=sticky、背景不透明）兜住。
 * 不读源码字符串——class 写在模板里 ≠ 用户真拿到吸顶行为，故只验挂载后的 DOM。
 */
import { describe, it, expect, afterEach } from 'vitest'
import TabBar from './TabBar.vue'
import { mountView, type Mounted } from '@/test/mount'

let m: Mounted | null = null
afterEach(() => { m?.cleanup(); m = null })

const TABS = [
  { value: 'a', label: '实时趋势' },
  { value: 'b', label: '专业快照' },
]

function root(mounted: Mounted): HTMLElement {
  const el = mounted.host.querySelector('.tabs')
  if (!el) throw new Error('TabBar 根节点 .tabs 未渲染')
  return el as HTMLElement
}

describe('TabBar 吸顶开关', () => {
  it('sticky=true 时根节点带 .tabs-sticky（吸顶样式的开关落到真 DOM）', async () => {
    m = await mountView({
      component: TabBar,
      props: { tabs: TABS, modelValue: 'a', sticky: true },
    })
    const el = root(m)
    expect(el.classList.contains('tabs-sticky'), 'sticky 开启须落到根节点 class').toBe(true)
    // 根节点仍是 tablist，吸顶 class 不能破坏无障碍语义或 Tab 渲染。
    expect(el.getAttribute('role')).toBe('tablist')
    expect(el.querySelectorAll('[role="tab"]').length).toBe(TABS.length)
  })

  it('sticky 省略时根节点不带 .tabs-sticky（定高页零影响）', async () => {
    m = await mountView({ component: TabBar, props: { tabs: TABS, modelValue: 'a' } })
    expect(root(m).classList.contains('tabs-sticky')).toBe(false)
  })

  it('sticky=false 显式关闭时同样不带该类', async () => {
    m = await mountView({ component: TabBar, props: { tabs: TABS, modelValue: 'a', sticky: false } })
    expect(root(m).classList.contains('tabs-sticky')).toBe(false)
  })
})
