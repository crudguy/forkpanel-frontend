// @vitest-environment jsdom
/**
 * 通知预览面板：点铃铛就地展开，不整页跳转。
 *
 * 为什么是行为测试而不是源码断言：这套改动的核心判据全都在「真机才成立」的层面——
 * 面板是否真的出现在 body 下（顶栏有 backdrop-filter，留在里面会被困成一条）、
 * 点击是否真的发出 markRead、未读数是否真的从共享 store 归零。断言模板里写了
 * `Teleport` 或 `@click` 无法证明任何一条。
 *
 * 纪律：所有请求走 `@/test/apiFake`（未登记的请求会变红），不 mock `api` 模块——
 * 那会把 `{data}` 解包与错误映射一起跳过去。
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { Router } from 'vue-router'
import NotificationBell from './NotificationBell.vue'
import { API } from '@/api/endpoints'
import { useNotificationsStore } from '@/stores/notifications'
import { mountView, type Mounted } from '@/test/mount'

interface Row {
  id: number
  ts: number
  level: string
  source: string
  title: string
  body: string | null
  read: boolean
}

/** 未读的比已读的更旧：用来证明弹窗按「未读优先」而不是单纯时间倒序。 */
const ROWS: Row[] = [
  { id: 9, ts: 1_700_000_000, level: 'warn', source: 'security', title: 'WAF 拦截次数超阈值', body: null, read: true },
  { id: 3, ts: 1_699_000_000, level: 'crit', source: 'backup', title: '备份计划 #3 执行失败', body: '**磁盘已满**', read: false },
]

const MANAGE = ['system.view', 'notification.manage', 'system.manage']

let m: Mounted | null = null
afterEach(() => {
  m?.cleanup()
  m = null
})

async function mountBell(opts: { rows?: Row[]; perms?: string[] } = {}): Promise<Mounted> {
  const rows = opts.rows ?? ROWS
  // unreadCount 用计数假件：首轮返回真实未读数，之后返回 0（模拟「已全部已读」后的对账）。
  // 静态 1 会让 readAll 之后的 refresh 把 store 写回 1，用例变成假红。
  let countCalls = 0
  const first = rows.filter((r) => !r.read).length
  m = await mountView({
    component: NotificationBell,
    perms: opts.perms ?? MANAGE,
    routes: {
      [API.notifications.list()]: rows,
      [API.notifications.unreadCount()]: () => ({ count: countCalls++ === 0 ? first : 0 }),
      [API.notifications.markRead(3)]: true,
      [API.notifications.readAll()]: { updated: 1 },
    },
  })
  return m
}

const bell = () => document.querySelector('.bell') as HTMLButtonElement | null
const panel = () => document.querySelector('#notification-popover') as HTMLElement | null
const buttonByText = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').trim() === text)!

describe('通知预览面板', () => {
  it('点铃铛就地展开：面板挂在 body 下，渲染最近 5 条', async () => {
    const mm = await mountBell()
    expect(panel()).toBeNull()

    bell()!.click()
    await mm.flush()

    const p = panel()
    expect(p).toBeTruthy()
    // Teleport 判据：必须是 body 的直接子节点。留在顶栏里会被 backdrop-filter
    // 当成包含块，遮罩只剩顶栏那一条，点内容区关不掉（用户菜单踩过）。
    expect(p!.parentElement).toBe(document.body)
    expect(p!.querySelectorAll('.np-item').length).toBe(2)
    expect(mm.fake.calls.some((c) => c.url.includes('limit=5'))).toBe(true)
    mm.fake.assertClean()
  })

  it('未读排在前面；正文不进 DOM（面板只给标题，完整正文留在通知页）', async () => {
    const mm = await mountBell()
    bell()!.click()
    await mm.flush()

    const first = panel()!.querySelector('.np-item') as HTMLElement
    expect(first.querySelector('.np-title')!.textContent).toBe('备份计划 #3 执行失败')
    expect(panel()!.textContent).not.toContain('磁盘已满')
  })

  it('点条目：标记已读、跳到来源页、面板关闭', async () => {
    const mm = await mountBell()
    bell()!.click()
    await mm.flush()

    ;(panel()!.querySelector('.np-btn') as HTMLButtonElement).click()
    await mm.flush()

    expect(mm.fake.count(API.notifications.markRead(3), 'POST')).toBe(1)
    const router = (mm.app.config.globalProperties as unknown as { $router: Router }).$router
    expect(router.currentRoute.value.path).toBe('/backups')
    expect(panel()).toBeNull()
  })

  it('全部已读：清零共享未读数（顶栏徽标同源），并收起「未读」标记', async () => {
    const mm = await mountBell()
    const store = useNotificationsStore()
    store.setUnread(1)

    bell()!.click()
    await mm.flush()

    const all = buttonByText(panel()!, '全部已读')
    expect(all.disabled).toBe(false)
    all.click()
    await mm.flush()

    expect(mm.fake.count(API.notifications.readAll(), 'POST')).toBe(1)
    expect(store.unread).toBe(0)
    expect(panel()!.querySelector('.np-head')!.textContent).not.toContain('未读')
  })

  it('无 notification.manage：全部已读置灰并给出原因，点了不发请求', async () => {
    const mm = await mountBell({ perms: ['system.view'] })
    const store = useNotificationsStore()
    store.setUnread(1)

    bell()!.click()
    await mm.flush()

    const all = buttonByText(panel()!, '全部已读')
    expect(all.disabled).toBe(true)
    expect(all.getAttribute('title')).toBe('无 notification.manage 权限')
    all.click()
    await mm.flush()
    expect(mm.fake.count(API.notifications.readAll(), 'POST')).toBe(0)
  })

  it('Esc 关闭并把焦点还给铃铛', async () => {
    const mm = await mountBell()
    bell()!.click()
    await mm.flush()

    const p = panel()!
    expect(document.activeElement).toBe(p)

    p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await mm.flush()

    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(bell())
  })

  it('没有通知时只给一句话，不留空白面板', async () => {
    const mm = await mountBell({ rows: [] })
    bell()!.click()
    await mm.flush()

    expect(panel()!.textContent).toContain('暂无需要处置的事件')
    expect(panel()!.querySelectorAll('.np-item').length).toBe(0)
  })
})
