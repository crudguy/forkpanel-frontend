// @vitest-environment jsdom
/**
 * 连通性自检的真挂载行为测试。
 *
 * 这条功能最容易「看起来做了、实际没用」，三种失效方式都不是编译错误：
 * 1. 点了没发请求（按钮没接上 handler）；
 * 2. 发到了错端点 / 没带 id（后端会拿空参数去连，或 404）；
 * 3. 按 HTTP 状态判成败——后端把「连不上」表达为 200 + `ok:false`，
 *    于是失败永远显示成绿色「连接成功」，而用户看到的是一个假的好消息。
 *
 * 因此断言必须落在：真请求、真请求体、真 DOM 文案（不是源码字符串）。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { mountView, type Mounted } from '@/test/mount'
import type { FakeRoute } from '@/test/apiFake'
import DatabasesView from '@/views/DatabasesView.vue'

const ENGINES = [
  { key: 'sqlite', label: 'SQLite', default_port: null, default_user: null, external: false, user_required: false, client_ready: true, readonly_sql: true, artifact_ext: 'db', schema_label: 'catalog' },
]

const CONN = {
  id: 7, name: 'appdb', engine: 'sqlite', host: null, port: null,
  default_db: '/tmp/app.db', client_ready: true, has_password: false,
  readonly_sql: true, remark: '',
}

let m: Mounted | null = null
afterEach(() => { m?.cleanup(); m = null })

async function mount(testResult: FakeRoute) {
  m = await mountView({
    component: DatabasesView,
    routes: {
      [API.db.connections()]: [CONN],
      [API.db.engines()]: { engines: ENGINES },
      [API.db.testConnection()]: testResult,
    },
    perms: ['db.view', 'db.manage'],
  })
  return m
}

/** 列表行里的自检按钮（文案随状态变化，按类名定位更稳）。 */
function rowTestBtn(mounted: Mounted): HTMLButtonElement {
  const b = mounted.host.querySelector<HTMLButtonElement>('.acts .btn-test')
  if (!b) throw new Error('连接行里没有自检按钮（选择器失效会静默空集通过）')
  return b
}

describe('连通性自检：列表行', () => {
  it('点「测试」真的打 test-connection，并带上连接 id', async () => {
    const mounted = await mount({ ok: true, engine: 'sqlite', latency_ms: 42 })
    rowTestBtn(mounted).click()
    await mounted.flush()

    expect(mounted.fake.count(API.db.testConnection(), 'POST')).toBe(1)
    // 不带 id = 拿空参数去连，后端只能 400；口令也无法解密
    expect(mounted.fake.lastBody(API.db.testConnection())).toMatchObject({ id: 7 })
    mounted.fake.assertClean()
  })

  it('ok:true 时按钮就地显示耗时（用户不用去看别处）', async () => {
    const mounted = await mount({ ok: true, engine: 'sqlite', latency_ms: 42 })
    rowTestBtn(mounted).click()
    await mounted.flush()

    const b = rowTestBtn(mounted)
    expect(b.textContent).toContain('42')
    expect(b.textContent).toContain('正常')
  })

  it('ok:false（HTTP 200）必须显示失败并把原因留在 title 上', async () => {
    const mounted = await mount({
      ok: false, engine: 'sqlite', latency_ms: 12,
      error: '认证失败: password authentication failed',
    })
    rowTestBtn(mounted).click()
    await mounted.flush()

    const b = rowTestBtn(mounted)
    // 这一条是防「按状态码判成败」：HTTP 200 ≠ 连得上
    expect(b.textContent).toContain('连接失败')
    expect(b.textContent).not.toContain('正常')
    expect(b.title).toContain('认证失败')
  })
})

describe('连通性自检：新增表单（尚未保存的连接）', () => {
  it('请求体不带 id，且带上表单里填的参数', async () => {
    const mounted = await mount({ ok: true, engine: 'sqlite', latency_ms: 5 })
    const card = mounted.host.querySelector<HTMLElement>('#db-create-card')
    if (!card) throw new Error('新增连接卡不存在')

    // SQLite 时「库名」字段的标签是「数据库文件」——按标签定位，不依赖 inputs 下标
    const label = [...card.querySelectorAll('label')]
      .find((l) => (l.textContent ?? '').includes('数据库文件'))
    const fileInput = label?.querySelector<HTMLInputElement>('input')
    if (!fileInput) throw new Error('表单里没有数据库文件输入框')
    fileInput.value = '/tmp/app.db'
    fileInput.dispatchEvent(new Event('input', { bubbles: true }))

    const btn = [...card.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.classList.contains('btn-test'))
    if (!btn) throw new Error('新增卡片没有自检按钮')
    btn.click()
    await mounted.flush()

    const body = mounted.fake.lastBody(API.db.testConnection()) as Record<string, unknown>
    expect(body.id).toBeUndefined()
    expect(body.engine).toBe('sqlite')
    expect(body.default_db).toBe('/tmp/app.db')
  })
})
