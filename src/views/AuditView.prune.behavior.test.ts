// @vitest-environment jsdom
/**
 * 审计页「受控裁剪」用户可见行为：
 * 有 system.manage 才能看到入口；必须走危险确认弹窗才下发；参数按表单值提交；
 * 无权限角色看不到任何清理入口。
 */
import { describe, it, expect } from 'vitest'
import AuditView from './AuditView.vue'
import { mountView, capsAllOk, type Mounted } from '@/test/mount'
import { API } from '@/api/endpoints'

const PAGE = {
  items: [
    { id: 3, ts: 1_700_000_003, actor: 'admin', actor_ip: '1.2.3.4', action: 'auth.login', target: 'admin', result: 'ok', detail_json: '{}' },
  ],
  page: 1, page_size: 20, total: 1,
}
const BASE_PERMS = ['audit.view', 'system.view']
const MANAGE_PERMS = [...BASE_PERMS, 'system.manage']

function btn(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
    .find((b) => (b.textContent ?? '').trim().includes(text))
}

async function setup(perms: string[], routes: Record<string, unknown> = {}): Promise<Mounted> {
  const m = await mountView({
    component: AuditView,
    caps: capsAllOk(),
    perms,
    routes: { [API.audit()]: PAGE, ...routes } as never,
  })
  await m.flush()
  return m
}

describe('审计页：受控裁剪', () => {
  it('有 system.manage：确认后按表单参数提交并显示清理结果', async () => {
    let sent: unknown = null
    const m = await setup(MANAGE_PERMS, {
      [API.auditPrune()]: (ctx: { body: unknown }) => {
        sent = ctx.body
        return { deleted: 3, retention_days: 30, max_rows: 1000 }
      },
    })
    try {
      const open = btn(m.host, '清理旧日志')
      expect(open, '有权限时应显示清理入口').toBeTruthy()
      open!.click()
      await m.flush()

      expect(m.fake.count(API.auditPrune(), 'POST'), '未确认前不得下发').toBe(0)
      const dialog = Array.from(document.querySelectorAll('[role="dialog"]'))
        .find((d) => d.textContent?.includes('清理旧审计日志'))
      expect(dialog, '必须走危险确认弹窗').toBeTruthy()

      const daysInput = dialog!.querySelector<HTMLInputElement>('input[aria-label="保留最近天数"]')!
      const maxInput = dialog!.querySelector<HTMLInputElement>('input[aria-label="最多保留行数"]')!
      expect(daysInput.value).toBe('90')
      expect(maxInput.value).toBe('50000')
      daysInput.value = '30'
      daysInput.dispatchEvent(new Event('input'))
      maxInput.value = '1000'
      maxInput.dispatchEvent(new Event('input'))

      btn(dialog!, '确认执行')!.click()
      await m.flush()

      expect(m.fake.count(API.auditPrune(), 'POST')).toBe(1)
      expect(sent).toEqual({ retention_days: 30, max_rows: 1000 })
      expect(m.host.textContent).toContain('已清理 3 条旧审计记录')
      expect(m.fake.count(API.audit(), 'GET'), '清理后应重载列表').toBe(2)
      m.fake.assertClean()
    } finally { m.cleanup() }
  })

  it('仅 audit.view 的角色看不到清理入口', async () => {
    const m = await setup(BASE_PERMS)
    try {
      expect(btn(m.host, '清理旧日志')).toBeUndefined()
      m.fake.assertClean()
    } finally { m.cleanup() }
  })
})
