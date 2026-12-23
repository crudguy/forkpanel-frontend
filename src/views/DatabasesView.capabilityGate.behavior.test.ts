// @vitest-environment jsdom
/**
 * 数据库页 `dbms.manage` 能力位门控的真挂载行为测试（P2-3）。
 *
 * 能力位「登记了没人读 = 假控制」：后端 `ensure_dbms` 在 DBMS_MANAGE=no 时
 * 对 14 个 handler 统一返 501(10009)。前端必须在**菜单/路由门、整页空态、
 * load() 请求、写按钮**四处同口径，否则引擎缺失时页面仍发请求、按钮仍可点，
 * 用户点了才吃 10009。
 *
 * 判据走真挂载 DOM + `fake.count` + `whyDisabledForPath`，不读源码字符串：
 * ① 能力位 no → 整页 EmptyState + reason，不发 /db/connections 与 /db/engines，
 *    无「新增连接」卡，菜单/路由门给出禁用原因；
 * ② 能力位 yes → 正常渲染并发两请求，菜单/路由门放行；
 * ③ 能力位 yes 但缺 db.manage → 列表可读、「新增连接」按钮 disabled（能力与权限分流）。
 * 负向对照：去掉 load() 的能力位早退 → ① 的请求数断言真红。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { CAP, type CapabilityMap } from '@/api/types'
import { whyDisabledForPath } from '@/composables/navPolicy'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import type { FakeRoute } from '@/test/apiFake'
import DatabasesView from '@/views/DatabasesView.vue'

const ENGINES = [
  { key: 'sqlite', label: 'SQLite', default_port: null, default_user: null,
    external: false, user_required: false, client_ready: true, readonly_sql: true,
    artifact_ext: 'db', schema_label: 'catalog' },
]

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

async function mountDatabases(caps: CapabilityMap, perms: string[]) {
  const routes: Record<string, FakeRoute> = {
    [API.db.connections()]: [],
    [API.db.engines()]: { engines: ENGINES },
  }
  m = await mountView({ component: DatabasesView, caps, perms, routes })
  return m
}

function createButton(): HTMLButtonElement | null {
  return [...document.querySelectorAll<HTMLButtonElement>('#db-create-card button')]
    .find((b) => b.textContent?.trim() === '新增连接') ?? null
}

/** 填名称让「新增连接」越过 `!form.name` 校验，使 disabled 只由 canManage 决定。 */
function fillName(mounted: Mounted, name: string): void {
  const card = mounted.host.querySelector<HTMLElement>('#db-create-card')
  const label = [...(card?.querySelectorAll('label') ?? [])]
    .find((l) => (l.textContent ?? '').trim().startsWith('名称'))
  const input = label?.querySelector('input')
  if (!input) throw new Error('找不到「名称」输入框')
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('HTMLInputElement.prototype.value 没有 setter（环境异常）')
  setter.call(input, name)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('数据库页 · dbms.manage 能力位真门控（P2-3）', () => {
  it('引擎缺失（supported=false）：整页空态 + reason，不发任何 db 请求，菜单/路由门置灰', async () => {
    const caps = capsAllOk({ [CAP.DBMS_MANAGE]: { supported: false, reason: 'no_db_engine' } })
    const mm = await mountDatabases(caps, ['db.view', 'db.manage'])

    expect(mm.host.querySelector('.empty .title')?.textContent?.trim()).toBe('未检测到可用的数据库引擎')
    expect(mm.host.querySelector('.empty .reason')?.textContent).toContain('原因：')
    expect(mm.host.querySelector('#db-create-card'), '不支持时不应渲染写操作表单').toBeNull()
    expect(createButton(), '不支持时不应有「新增连接」按钮').toBeNull()
    // capabilityGate 早退：不能打后端吃 501(10009)
    expect(mm.fake.count(API.db.connections(), 'GET'), '引擎缺失不该发连接列表请求').toBe(0)
    expect(mm.fake.count(API.db.engines(), 'GET'), '引擎缺失不该发引擎元数据请求').toBe(0)
    const why = whyDisabledForPath(mm.auth, '/databases')
    expect(why, '菜单/路由门必须与整页空态同口径置灰').not.toBeNull()
    expect(why).toContain('当前环境不支持')
  })

  it('引擎可用（supported=true）：正常渲染、发两请求，菜单/路由门放行', async () => {
    const mm = await mountDatabases(capsAllOk(), ['db.view', 'db.manage'])

    expect(mm.host.querySelector('#db-create-card'), '能力在位应渲染新增连接卡').toBeTruthy()
    fillName(mm, 'local-db')
    await mm.flush()
    expect(createButton()?.disabled, '有 db.manage 权限且表单合法时按钮应可用').toBe(false)
    expect(mm.fake.count(API.db.connections(), 'GET')).toBe(1)
    expect(mm.fake.count(API.db.engines(), 'GET')).toBe(1)
    expect(whyDisabledForPath(mm.auth, '/databases')).toBeNull()
  })

  it('能力在位但缺 db.manage：列表可读，「新增连接」按钮 disabled', async () => {
    const mm = await mountDatabases(capsAllOk(), ['db.view'])

    expect(mm.fake.count(API.db.connections(), 'GET')).toBe(1)
    // 同样填好表单，排除 `!form.name` 干扰，确保 disabled 只来自缺 db.manage
    fillName(mm, 'local-db')
    await mm.flush()
    expect(createButton()?.disabled, '缺 db.manage 时新增按钮必须置灰').toBe(true)
    expect(whyDisabledForPath(mm.auth, '/databases'), '只读用户仍可进数据库页').toBeNull()
  })
})
