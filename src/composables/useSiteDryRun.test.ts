/**
 * 站点变更预演（从 SiteFormDialog 抽离）。
 *
 * 预演结果是「只读影响面」，错了不会报错、只会让人按过期/错误的信息做决定：
 * 表单一变必须清空；失败必须可见；owner 的自定义片段要随预演一起算。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref } from 'vue'

vi.mock('@/api/client', () => ({
  api: { post: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))

const { api } = await import('@/api/client')
const { emptyForm } = await import('@/composables/siteFormModel')
const { useSiteDryRun } = await import('./useSiteDryRun')
const { API } = await import('@/api/endpoints')

const RESULT = {
  name: 'demo', target: '/etc/nginx/demo.conf', domains_before: [], domains_after: ['demo.com'],
  root_before: '', root_after: '/srv/demo', kind_before: '', kind_after: 'static',
  waf_before: null, waf_after: null,
  actions: { write_conf: true, delete_stale: [], backup_manual: false, reload_planned: true,
    htpasswd_write: false, dir_create: [], db_upsert: true, version_archive: false },
  warnings: [], validated: true, config_diff: true, manual_skip: false,
}

function make(owner = false) {
  const form = ref(emptyForm())
  return { form, m: useSiteDryRun({ form, isOwner: () => owner }) }
}

beforeEach(() => { vi.clearAllMocks() })

describe('preview', () => {
  it('成功：载荷用 trim 后的名称与拆分后的域名，并返回结果', async () => {
    vi.mocked(api.post).mockResolvedValue(RESULT)
    const { form, m } = make(true)
    form.value.name = '  demo  '
    form.value.domains = ' a.com, b.com '
    await m.preview()
    expect(api.post).toHaveBeenCalledTimes(1)
    const [url, body] = vi.mocked(api.post).mock.calls[0]
    expect(url).toBe(API.sites.applyDryRun())
    expect(body).toMatchObject({ name: 'demo', domains: ['a.com', 'b.com'] })
    expect(m.result.value).toEqual(RESULT)
    expect(m.busy.value).toBe(false)
  })

  it('owner 才带 custom_conf（缺省 = 保留库中现值，非 owner 传了反而误清）', async () => {
    vi.mocked(api.post).mockResolvedValue(RESULT)
    const { form, m } = make(false)
    form.value.name = 'demo'
    form.value.customConf = 'add_header X-Test 1;'
    await m.preview()
    expect(vi.mocked(api.post).mock.calls[0][1]).not.toHaveProperty('custom_conf')

    const own = make(true)
    own.form.value.name = 'demo'
    own.form.value.customConf = 'add_header X-Test 1;'
    await own.m.preview()
    expect(vi.mocked(api.post).mock.calls[1][1]).toMatchObject({ custom_conf: 'add_header X-Test 1;' })
  })

  it('失败：错误可见、结果为空、busy 复位', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('boom'))
    const { form, m } = make()
    form.value.name = 'demo'
    await m.preview()
    expect(m.err.value).toBe('boom')
    expect(m.result.value).toBeNull()
    expect(m.busy.value).toBe(false)
  })

  it('重新预演先清掉旧结果与旧错误（不能一边转圈一边显示上次结论）', async () => {
    vi.mocked(api.post).mockResolvedValue(RESULT)
    const { form, m } = make()
    form.value.name = 'demo'
    await m.preview()
    expect(m.result.value).toEqual(RESULT)

    let resolve!: (v: unknown) => void
    vi.mocked(api.post).mockReturnValue(new Promise(r => { resolve = r }) as never)
    const p = m.preview()
    expect(m.result.value).toBeNull()
    expect(m.busy.value).toBe(true)
    resolve(RESULT)
    await p
  })

  it('表单一变就作废：旧影响面不能留着让人照做', async () => {
    vi.mocked(api.post).mockResolvedValue(RESULT)
    const { form, m } = make()
    form.value.name = 'demo'
    await m.preview()
    form.value.root = '/srv/other'
    await nextTick()
    expect(m.result.value).toBeNull()
    expect(m.err.value).toBe('')
  })
})
