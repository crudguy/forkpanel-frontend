// @vitest-environment jsdom
// 审计页「每页条数 · 全部」：服务端单页上限 100，必须逐页拉取后合并展示，
// 且分页脚真的露出「全部」档位（此前 allow-all=false 整档被关掉）。
import { describe, it, expect } from 'vitest'
import AuditView from './AuditView.vue'
import { mountView, capsAllOk } from '@/test/mount'
import { API } from '@/api/endpoints'
import { PAGE_SIZE_ALL } from '@/composables/useTableControls'

const PERMS = ['audit.view', 'system.view']

function entry(id: number) {
  return {
    id, ts: 1_700_000_000 + id, actor: 'admin', actor_ip: '1.2.3.4',
    action: 'auth.login', target: 'admin', result: 'ok', detail_json: '{}',
  }
}

/** 假件按查询串里的 page/page_size 切片，模拟真实后端的分页行为。 */
function auditRoute(all: ReturnType<typeof entry>[]) {
  return (ctx: { url: string }) => {
    const q = new URL(ctx.url, 'http://x').searchParams
    const p = Number(q.get('page') ?? 1)
    const ps = Number(q.get('page_size') ?? 20)
    return { items: all.slice((p - 1) * ps, p * ps), page: p, page_size: ps, total: all.length }
  }
}

describe('审计页 · 每页条数「全部」', () => {
  it('分页脚提供「全部」；选中后按 100/页逐页拉取并合并全部记录', async () => {
    const all = Array.from({ length: 130 }, (_, i) => entry(1000 - i))
    const m = await mountView({
      component: AuditView,
      caps: capsAllOk(),
      perms: PERMS,
      routes: { [API.audit()]: auditRoute(all) },
    })
    await m.flush()

    const sel = [...m.host.querySelectorAll<HTMLSelectElement>('select')]
      .find((s) => s.getAttribute('aria-label') === '每页条数')
    expect(sel, '分页脚的每页条数下拉未渲染').toBeTruthy()
    expect([...sel!.options].some((o) => o.textContent?.trim() === '全部')).toBe(true)

    sel!.value = String(PAGE_SIZE_ALL)
    sel!.dispatchEvent(new Event('change', { bubbles: true }))
    await m.flush()
    await m.flush()

    expect(m.host.querySelectorAll('tbody tr.data-row').length).toBe(130)
    expect(m.host.textContent).toContain('共 130 条 · 全部')
    const auditCalls = m.fake.calls
      .filter((c) => c.url.startsWith(`${API.audit()}?`))
      .map((c) => new URL(c.url, 'http://x').searchParams)
    // 首屏一次（page_size=20）+ 全部模式两次（page_size=100 的 page 1/2）
    const allCalls = auditCalls.filter((q) => q.get('page_size') === '100')
    expect(allCalls.map((q) => q.get('page'))).toEqual(['1', '2'])
    m.fake.assertClean()
    m.cleanup()
  })
})
