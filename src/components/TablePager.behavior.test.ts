// @vitest-environment jsdom
/**
 * 分页条公共组件行为：全站恒有「全部」档位；服务端无总数表在「全部」下仍保持可见、
 * 摘要不再说「第 1 页」、上下页按钮锁死（否则用户切到全部后分页脚消失，再也切不回来）。
 */
import { describe, it, expect } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountView } from '@/test/mount'
import TablePager from '@/components/TablePager.vue'
import { PAGE_SIZE_ALL } from '@/composables/useTableControls'

interface PagerProps {
  total?: number | null
  page: number
  size: number
  pageCount?: number
  hasNext?: boolean
}

async function mountPager(props: PagerProps, onSize?: (v: number) => void) {
  const Wrap = defineComponent({
    setup: () => () => h(TablePager, {
      ...props,
      'onUpdate:size': (v: number) => onSize?.(v),
    }),
  })
  return mountView({ component: Wrap })
}

describe('TablePager', () => {
  it('每页条数下拉恒含「全部」档位', async () => {
    const m = await mountPager({ total: 35, page: 1, size: 20, pageCount: 2 })
    await m.flush()
    const sel = m.host.querySelector('select[aria-label="每页条数"]') as HTMLSelectElement | null
    expect(sel).not.toBeNull()
    expect([...sel!.options].map((o) => o.textContent?.trim())).toContain('全部')
    m.cleanup()
  })

  it('无总数表选「全部」：分页脚仍可见，摘要显示「全部」，上一页/下一页都禁用', async () => {
    const m = await mountPager({ total: null, page: 1, size: PAGE_SIZE_ALL, hasNext: false })
    await m.flush()
    const pager = m.host.querySelector('.pager')
    expect(pager, '全部档位下分页脚不得消失').not.toBeNull()
    expect(m.host.querySelector('.pager .muted')?.textContent?.trim()).toBe('全部')
    const btns = [...m.host.querySelectorAll<HTMLButtonElement>('.pager button')]
    expect(btns.map((b) => b.textContent?.trim())).toEqual(['上一页', '下一页'])
    expect(btns.every((b) => b.disabled)).toBe(true)
    m.cleanup()
  })

  it('切换档位通过 update:size 传出哨兵值', async () => {
    let got = 0
    const m = await mountPager({ total: 35, page: 1, size: 20, pageCount: 2 }, (v) => { got = v })
    await m.flush()
    const sel = m.host.querySelector('select[aria-label="每页条数"]') as HTMLSelectElement
    sel.value = String(PAGE_SIZE_ALL)
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    await m.flush()
    expect(got).toBe(PAGE_SIZE_ALL)
    m.cleanup()
  })

  it('已知总数且选「全部」：摘要为「共 N 条 · 全部」', async () => {
    const m = await mountPager({ total: 72, page: 1, size: PAGE_SIZE_ALL, pageCount: 1 })
    await m.flush()
    expect(m.host.querySelector('.pager .muted')?.textContent?.trim()).toBe('共 72 条 · 全部')
    m.cleanup()
  })
})
