// @vitest-environment jsdom
/**
 * 弹窗分区导航（站点 / 应用共用）。
 *
 * 这些行为错了页面不报错、只是「点了导航没反应」或「红点标错段」，靠肉眼很难发现：
 * 滚动落点偏移、末段被浏览器夹位置后高亮回弹、字段错误归属哪一段。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { ref } from 'vue'
import { useSectionNav } from './useSectionNav'

const sections = [
  { id: 'a', label: '基础' },
  { id: 'b', label: '进程' },
  { id: 'c', label: '托管' },
] as const

/** 假滚动容器：只实现本 composable 用到的 scrollTop / scrollTo / querySelector。 */
function fakeBody(tops: Record<string, number>) {
  const scrollTo = vi.fn()
  const raw: { scrollTop: number; scrollTo: typeof scrollTo; querySelector: (s: string) => unknown } = {
    scrollTop: 0,
    scrollTo,
    querySelector: (sel: string) => {
      const id = sel.replace(/^#/, '')
      return id in tops ? { offsetTop: tops[id] } : null
    },
  }
  return { body: raw as unknown as HTMLElement, raw, scrollTo }
}

function make(tops: Record<string, number>, fieldErrs = ref<Record<string, string>>({})) {
  const { body, raw, scrollTo } = fakeBody(tops)
  const nav = useSectionNav({
    body: ref(body),
    sections,
    fieldErrs,
    fieldSection: (k) => (k === 'name' || k === 'root' ? 'a' : k === 'port' ? 'b' : ''),
  })
  return { nav, raw, scrollTo }
}

afterEach(() => { vi.useRealTimers() })

describe('secErrs', () => {
  it('字段级错误映射到所属分区，并去重；无归属字段不点亮任何段', () => {
    const { nav } = make({}, ref({ name: '必填', root: '非法', port: '越界', stray: '无处安放' }))
    expect(nav.secErrs.value).toEqual({ a: true, b: true })
  })

  it('清掉错误后红点随之消失（不是一次性粘住）', () => {
    const errs = ref<Record<string, string>>({ name: '必填' })
    const { nav } = make({}, errs)
    expect(nav.secErrs.value).toEqual({ a: true })
    errs.value = {}
    expect(nav.secErrs.value).toEqual({})
  })
})

describe('scrollToSec', () => {
  it('按分区顶部偏移 14 滚动，并立即高亮该段', () => {
    const { nav, scrollTo } = make({ a: 0, b: 300, c: 600 })
    nav.scrollToSec('b')
    expect(scrollTo).toHaveBeenCalledWith({ top: 286, behavior: 'smooth' })
    expect(nav.activeSec.value).toBe('b')
  })

  it('分区不存在时不动（不抛错、不改高亮）', () => {
    const { nav, scrollTo } = make({ a: 0 })
    nav.scrollToSec('nope')
    expect(scrollTo).not.toHaveBeenCalled()
    expect(nav.activeSec.value).toBe('a')
  })

  it('点导航后短暂锁住高亮：滚动事件不会把高亮弹回上一段', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const { nav, raw } = make({ a: 0, b: 300, c: 600 })
    nav.scrollToSec('c')
    // 末尾分区下方内容不足时浏览器会把 scrollTop 夹在 600 以下，此时按滚动算会得出 b
    raw.scrollTop = 500
    nav.onBodyScroll()
    expect(nav.activeSec.value).toBe('c')

    vi.advanceTimersByTime(700)
    nav.onBodyScroll()
    expect(nav.activeSec.value).toBe('b')
  })
})

describe('onBodyScroll', () => {
  it('取「顶部已越过 28px 阈值」的最后一个分区（反向高亮）', () => {
    const { nav, raw } = make({ a: 0, b: 300, c: 600 })
    raw.scrollTop = 350
    nav.onBodyScroll()
    expect(nav.activeSec.value).toBe('b')

    raw.scrollTop = 650
    nav.onBodyScroll()
    expect(nav.activeSec.value).toBe('c')
  })

  it('回到顶部时高亮第一段', () => {
    const { nav, raw } = make({ a: 0, b: 300, c: 600 })
    raw.scrollTop = 650
    nav.onBodyScroll()
    expect(nav.activeSec.value).toBe('c')
    raw.scrollTop = 0
    nav.onBodyScroll()
    expect(nav.activeSec.value).toBe('a')
  })
})

describe('resetTop', () => {
  it('滚回顶部并复位到第一段（上次停在哪段不带进新一次编辑）', () => {
    const { nav, raw, scrollTo } = make({ a: 0, b: 300, c: 600 })
    raw.scrollTop = 650
    nav.onBodyScroll()
    nav.resetTop()
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0 })
    expect(nav.activeSec.value).toBe('a')
  })
})
