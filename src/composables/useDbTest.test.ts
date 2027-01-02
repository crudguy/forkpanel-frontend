/**
 * 数据库连接自检（从 DatabasesView 抽离后单测）。
 *
 * 重点钉住两个踩过的坑：
 *  - 成败看后端 data.ok，HTTP 200 也可能是「连不上」，不能按状态码判；
 *  - 外部引擎才带 host/port/user/password，本地文件型引擎（SQLite）带这些会出错。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/api/client', () => ({
  api: { post: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
  toast: vi.fn(),
}))
vi.mock('@/api/endpoints', () => ({ API: { db: { testConnection: () => '/db/test-connection' } } }))

const { api } = await import('@/api/client')
const {
  testLabel, testTitle, formTestPayload, runTest, TEST_TIMEOUT_MS,
} = await import('./useDbTest')

const isLocal = (key: string) => key === 'sqlite'
const form = (over: Partial<Parameters<typeof formTestPayload>[0]> = {}) => ({
  engine: 'postgres', host: 'db.example.com', port: '5432',
  user: ' admin ', password: 'secret', default_db: 'app', ...over,
})

beforeEach(() => { vi.clearAllMocks() })

describe('纯函数：按钮文案', () => {
  it('三种状态与空态的文案', () => {
    expect(testLabel(null)).toBe('测试')
    expect(testLabel({ status: 'testing' })).toBe('测试中…')
    expect(testLabel({ status: 'ok', ms: 82 })).toBe('正常 82ms')
    expect(testLabel({ status: 'fail', msg: 'x' })).toBe('连接失败')
  })

  it('title 显示完整失败原因 / 成功耗时，空态用传入的 idle', () => {
    expect(testTitle(null, '闲置提示')).toBe('闲置提示')
    expect(testTitle({ status: 'testing' }, 'idle')).toBe('正在连接…')
    expect(testTitle({ status: 'ok', ms: 82 }, 'idle')).toBe('连通，耗时 82 ms')
    expect(testTitle({ status: 'fail', msg: 'permission denied for database' }, 'idle'))
      .toBe('permission denied for database')
  })
})

describe('formTestPayload：外部引擎与本地引擎口径', () => {
  it('外部引擎带连接参数，user 去空格、端口转数字', () => {
    expect(formTestPayload(form(), isLocal)).toEqual({
      engine: 'postgres', host: 'db.example.com', port: 5432,
      user: 'admin', password: 'secret', default_db: 'app',
    })
  })

  it('SQLite 不带 host/port/user/password（这些字段对文件型引擎无意义）', () => {
    expect(formTestPayload(form({ engine: 'sqlite' }), isLocal)).toEqual({
      engine: 'sqlite', host: undefined, port: undefined,
      user: undefined, password: undefined, default_db: 'app',
    })
  })

  it('空串字段不发（后端把空串视同未填），0 端口不当真', () => {
    const p = formTestPayload(form({ host: '', port: '', user: '', password: '', default_db: '' }), isLocal)
    expect(p.host).toBeUndefined()
    expect(p.port).toBeUndefined()
    expect(p.user).toBeUndefined()
    expect(p.password).toBeUndefined()
    expect(p.default_db).toBeUndefined()
  })
})

describe('runTest：data.ok 才是成败判据', () => {
  it('HTTP 200 + ok=true → ok，带耗时', async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true, latency_ms: 82 })
    expect(await runTest({ id: 1 })).toEqual({ status: 'ok', ms: 82 })
  })

  it('HTTP 200 + ok=false → fail，用后端 error 文案', async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: false, error: 'password authentication failed' })
    expect(await runTest({ id: 1 })).toEqual({ status: 'fail', msg: 'password authentication failed' })
  })

  it('ok=false 但无 error → 兜底文案，不空着', async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: false })
    expect(await runTest({ id: 1 })).toEqual({ status: 'fail', msg: '连接失败' })
  })

  it('HTTP 4xx（权限/平台不支持）→ fail，取 detail.reason', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('403'))
    expect(await runTest({ id: 1 })).toEqual({ status: 'fail', msg: 'E:Error: 403' })
  })

  it('超时预算比后端命令超时长（30s > 20s），不会先于后端报「请求超时」', async () => {
    expect(TEST_TIMEOUT_MS).toBeGreaterThan(20_000)
    vi.mocked(api.post).mockResolvedValue({ ok: true, latency_ms: 1 })
    await runTest({ id: 1 })
    const opts = vi.mocked(api.post).mock.calls[0][2]
    expect(opts?.signal).toBeInstanceOf(AbortSignal)
  })
})
