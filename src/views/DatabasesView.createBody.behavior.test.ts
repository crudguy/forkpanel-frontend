// @vitest-environment jsdom
/**
 * 数据库「新增连接」按引擎门控下发体的真挂载行为测试（P2-1）。
 *
 * 判据走 `fake.lastBody(API.db.connections(),'POST')`，不读源码字符串：
 * ① 外部引擎（mysql）：body 里 port 是**数字**、user 带上、无 password；
 * ② 本地引擎（sqlite）：body 里**没有** port/user 字段（ext && 三元门控）。
 * 负向对照：若实现把 port 发成字符串 / 本地引擎漏带凭据，判据会红。
 *
 * jsdom 里驱动 <input> 的 v-model 回写不可靠（DOM value ≠ form.name），
 * 因此改走 `defineExpose({ form })` 直读组件实例的响应式表单，
 * 表单状态由 `setByLabel` 通过原生 setter + 事件驱动，再用 exposed 复核。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { ref as vueRef, type Ref } from 'vue'
import { API } from '@/api/endpoints'
import { capsAllOk, mountView, type Mounted } from '@/test/mount'
import DatabasesView from '@/views/DatabasesView.vue'

// 与后端 ALL_ENGINES 对齐的极简夹具（只需 external 标志即可驱动 ext 门控）
const ENGINES = [
  { key: 'sqlite', label: 'SQLite', default_port: null, default_user: null, external: false, user_required: false, client_ready: true, readonly_sql: true, artifact_ext: 'db', schema_label: 'catalog' },
  { key: 'mysql', label: 'MySQL', default_port: 3306, default_user: 'root', external: true, user_required: true, client_ready: true, readonly_sql: false, artifact_ext: 'sql', schema_label: '' },
]

interface DatabasesExposed {
  form: { name: string; engine: string; host: string; port: string; user: string; password: string; default_db: string }
  busy: boolean
  canManage: boolean
}

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

const ref: Ref<unknown> = vueRef(null)

async function mountDatabases() {
  m = await mountView({
    component: DatabasesView,
    perms: ['db.view', 'db.manage'],
    componentRef: ref as Ref<unknown>,
    routes: {
      [API.db.connections()]: [],
      [API.db.engines()]: { engines: ENGINES },
    },
  })
  return m
}

function exposed(mounted: Mounted): DatabasesExposed {
  return mounted.componentRef as DatabasesExposed
}

function card(): HTMLElement {
  const c = document.querySelector<HTMLElement>('#db-create-card')
  if (!c) throw new Error('新增连接卡不存在（定位失效会静默空集通过）')
  return c
}

function setByLabel(labelText: string, val: string) {
  const labels = [...card().querySelectorAll('label')]
  const target = labels.find((l) => (l.textContent ?? '').trim().startsWith(labelText))
  const input = target?.querySelector('input')
  if (!input) throw new Error(`找不到「${labelText}」输入框（定位失效会静默空集通过）`)
  input.value = val
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setEngine(key: string) {
  const sel = card().querySelector<HTMLSelectElement>('select')!
  sel.value = key
  sel.dispatchEvent(new Event('change', { bubbles: true }))
}

function submit(): HTMLButtonElement {
  const btn = [...card().querySelectorAll<HTMLButtonElement>('button')]
    .find((b) => b.textContent?.trim() === '新增连接')!
  if (!btn) throw new Error('找不到「新增连接」按钮')
  return btn
}

describe('数据库 · 新增连接按引擎门控下发（P2-1）', () => {
  it('外部引擎 mysql：port 以数字下发、user 带上、password 缺省不带', async () => {
    const mm = await mountDatabases()
    setEngine('mysql'); await mm.flush()
    setByLabel('名称', 'ext-db')
    setByLabel('端口', '3307')
    setByLabel('用户名', 'dbuser')
    const exp = exposed(mm)
    // jsdom 里驱动 DOM 后，Vue 的 v-model 未必同步回写 form.name；
    // 用 defineExpose 直接验证组件实例的响应式表单实际值。
    expect(exp.form.name, 'v-model 必须把「名称」写进 form.name').toBe('ext-db')
    expect(exp.form.user, 'v-model 必须把「用户名」写进 form.user').toBe('dbuser')
    expect(exp.form.port, 'v-model 必须把「端口」写进 form.port').toBe('3307')
    // flush 让 Vue 同步渲染：按钮 disabled 依赖 form.name / form.user，
    // DOM 上 button.disabled 属性只有重渲染后才更新，jsdom 里 click() 前必须先 flush。
    await mm.flush()
    submit().click()
    await mm.flush()

    const body = mm.fake.lastBody(API.db.connections(), 'POST') as
      { name?: string; engine?: string; port?: unknown; user?: string; password?: string }
    expect(mm.fake.count(API.db.connections(), 'POST')).toBe(1)
    expect(body.engine).toBe('mysql')
    expect(body.name).toBe('ext-db')
    expect(body.port, '端口必须数值化（不是字符串）').toBe(3307)
    expect(body.user).toBe('dbuser')
    expect('password' in body, '口令留空时不得下发 password 键').toBe(false)
  })

  it('本地引擎 sqlite：不下发 port / user（ext && 门控）', async () => {
    const mm = await mountDatabases()
    setEngine('sqlite'); await mm.flush()
    setByLabel('名称', 'local-db')
    await mm.flush() // 按钮 disabled 依赖 form.name，重渲染后才更新 DOM 属性
    submit().click()
    await mm.flush()

    const body = mm.fake.lastBody(API.db.connections(), 'POST') as
      { engine?: string; port?: unknown; user?: string; password?: string }
    expect(mm.fake.count(API.db.connections(), 'POST')).toBe(1)
    expect(body.engine).toBe('sqlite')
    expect('port' in body, '本地引擎不得带 port').toBe(false)
    expect('user' in body, '本地引擎不得带 user').toBe(false)
  })
})
