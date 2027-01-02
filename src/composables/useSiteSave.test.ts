/**
 * 站点保存链路（校验 / 落库 / 下发 / 错误落点）的行为测试。
 *
 * 这些语义错了不会崩，只会静默做错事：
 *  - 手动维护站点少弹一次二选一 ⇒ 面板显示 A、磁盘还是 B；
 *  - 保存失败落到顶部通用条而不是字段旁 ⇒ 用户对着表单不知道改哪；
 *  - 非 owner 误带 custom_conf ⇒ 把库里已有的手写片段清空。
 *
 * 末尾附源码接线守卫：视图若把 composable 拆了又抄回本地一份 save/commitSave，
 * 行为测试仍会全绿而页面实际没走这里。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { ref } from 'vue'
import type { Site } from '@/api/types'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { post: vi.fn(), patch: vi.fn() } }
})

const { api, ApiError } = await import('@/api/client')
const { emptyForm, confSpecNow } = await import('@/composables/siteFormModel')
const { useSiteSave, existingCertFields } = await import('./useSiteSave')
const { API } = await import('@/api/endpoints')

function editSite(over: Partial<Site> = {}): Site {
  return {
    id: 7, name: 'demo', domains: ['demo.com'], root: '', enabled: true,
    manual_conf: false, conf_stale: false, ...over,
  } as unknown as Site
}

function make(opts: {
  editing?: Site | null
  webSupported?: boolean
  isOwner?: boolean
} = {}) {
  const form = ref(emptyForm())
  form.value.name = 'demo'
  form.value.domains = 'demo.com'
  const editing = ref<Site | null>(opts.editing ?? null)
  const busy = ref(false)
  const formError = ref('')
  const fieldErrs = ref<Record<string, string>>({})
  const errSeq = ref(0)
  const saveAsk = ref(false)
  const confManual = ref(false)
  const confStale = ref(false)
  const confSpecBase = ref('')
  const webSupported = ref(opts.webSupported ?? true)
  const isOwner = ref(opts.isOwner ?? false)
  const revealField = vi.fn()
  const onSaved = vi.fn()

  const m = useSiteSave({
    form, editing, busy, formError, fieldErrs, errSeq,
    saveAsk, confManual, confStale, confSpecBase,
    webSupported, isOwner, revealField, onSaved,
  })
  return {
    m, form, editing, busy, formError, fieldErrs, errSeq,
    saveAsk, confManual, confStale, confSpecBase, revealField, onSaved,
  }
}

beforeEach(() => { vi.clearAllMocks() })

describe('前置校验：逐字段收集', () => {
  it('名称为空 → 挂 name 字段，递增错误序号并滚到该字段，不发请求', async () => {
    const s = make()
    s.form.value.name = '  '
    await s.m.save()

    expect(s.fieldErrs.value).toMatchObject({ name: '请填写站点名称' })
    expect(s.errSeq.value).toBe(1)
    expect(s.revealField).toHaveBeenCalledWith('name')
    expect(s.busy.value).toBe(false)
    expect(api.post).not.toHaveBeenCalled()
  })

  it('域名格式错 → 挂 domains，且保留具体是哪一个域名', async () => {
    const s = make()
    s.form.value.domains = 'ok.com, localhost'
    await s.m.save()

    expect(s.fieldErrs.value.domains).toContain('localhost')
    expect(s.revealField).toHaveBeenCalledWith('domains')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('routed 缺 / 兜底路由 → 拒绝保存（漏掉的路径会落到别的站点）', async () => {
    const s = make()
    s.form.value.kind = 'routed'
    s.form.value.routes = []
    await s.m.save()

    expect(s.fieldErrs.value.routes).toContain('至少需要一条路由')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('非 owner 不校验 customConf 字节数（后端也不会接收该字段）', async () => {
    const s = make({ isOwner: false })
    s.form.value.customConf = 'x'.repeat(64 * 1024 + 1)
    vi.mocked(api.post).mockResolvedValue({ deployed: true } as never)
    await s.m.save()

    expect(s.fieldErrs.value.customConf).toBeUndefined()
    expect(s.onSaved).toHaveBeenCalled()
  })

  it('review order：一次把多个字段错误都标出来，而非只报第一个', async () => {
    const s = make()
    s.form.value.name = ''
    s.form.value.domains = ''
    await s.m.save()
    expect(Object.keys(s.fieldErrs.value).sort()).toEqual(['domains', 'name'])
  })
})

describe('保存：默认路径', () => {
  it('新建 → create + apply，成功后把文案交给 onSaved（关弹窗/刷新/toast 由视图做）', async () => {
    vi.mocked(api.post).mockResolvedValue({ deployed: true } as never)
    const s = make()
    await s.m.save()

    expect(api.post).toHaveBeenNthCalledWith(1, API.sites.create(), expect.objectContaining({
      name: 'demo', domains: ['demo.com'],
    }))
    expect(api.post).toHaveBeenNthCalledWith(2, API.sites.apply(), expect.any(Object))
    expect(s.onSaved).toHaveBeenCalledWith('已保存站点 demo 并下发配置')
    expect(s.busy.value).toBe(false)
    expect(s.formError.value).toBe('')
  })

  it('编辑 → patch 到站点 id，不走 create', async () => {
    vi.mocked(api.patch).mockResolvedValue({} as never)
    vi.mocked(api.post).mockResolvedValue({ deployed: true } as never)
    const s = make({ editing: editSite() })
    await s.m.save()

    expect(api.patch).toHaveBeenCalledWith(API.sites.patch(7), expect.objectContaining({ name: 'demo' }))
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(vi.mocked(api.post).mock.calls[0][0]).toBe(API.sites.apply())
  })

  it('未接入 Web 服务器 → 只落库，文案如实说明「仅登记，未下发」', async () => {
    vi.mocked(api.post).mockResolvedValue({} as never)
    const s = make({ webSupported: false })
    await s.m.save()

    expect(api.post).toHaveBeenCalledTimes(1)
    expect(vi.mocked(api.post).mock.calls[0][0]).toBe(API.sites.create())
    expect(s.onSaved).toHaveBeenCalledWith('已保存站点 demo（未接入 Web 服务器：仅登记，未下发）')
  })

  it('owner 的自定义片段随 apply 下发（非 owner 不带，避免误清库中现值）', async () => {
    vi.mocked(api.post).mockResolvedValue({ deployed: true } as never)
    const own = make({ isOwner: true })
    own.form.value.customConf = 'add_header X-Test 1;'
    await own.m.save()
    expect(vi.mocked(api.post).mock.calls[1][1]).toHaveProperty('custom_conf', 'add_header X-Test 1;')

    const no = make({ isOwner: false })
    no.form.value.customConf = 'add_header X-Test 1;'
    await no.m.save()
    expect(vi.mocked(api.post).mock.calls.at(-1)![1]).not.toHaveProperty('custom_conf')
  })

  it('apply 返回 regenerated/backup → 文案点明已覆盖磁盘且备份去向', async () => {
    vi.mocked(api.post).mockResolvedValue({ regenerated: true, backup: '/bak/demo.conf' } as never)
    const s = make()
    await s.m.save()
    expect(s.onSaved).toHaveBeenCalledWith(expect.stringContaining('已按表单重新生成配置并覆盖磁盘文件'))
    expect(s.onSaved).toHaveBeenCalledWith(expect.stringContaining('原配置已自动备份'))
  })

  it('apply 返回 deployed=false → 停用态如实告知「已登记但未下发」', async () => {
    vi.mocked(api.post).mockResolvedValue({ deployed: false } as never)
    const s = make()
    await s.m.save()
    expect(s.onSaved).toHaveBeenCalledWith('已保存站点 demo：当前为停用状态，配置已登记但未下发')
  })
})

describe('手动维护站点：保存二选一', () => {
  it('实时 manual + 表单改了影响配置的字段 → 不提交，先弹二选一', async () => {
    const s = make({ editing: editSite() })
    s.confManual.value = true
    s.confSpecBase.value = confSpecNow(s.form.value)
    s.form.value.domains = 'changed.com'   // 影响配置的字段变了

    await s.m.save()

    expect(s.saveAsk.value).toBe(true)
    expect(api.post).not.toHaveBeenCalled()
    expect(api.patch).not.toHaveBeenCalled()
    expect(s.busy.value).toBe(false)
  })

  it('快照里 manual_conf=true 也要弹（不能只信配置区本次会话的实时状态）', async () => {
    const s = make({ editing: editSite({ manual_conf: true }) })
    s.form.value.domains = 'changed.com'
    s.confSpecBase.value = 'baseline-that-differs'

    await s.m.save()

    expect(s.saveAsk.value).toBe(true)
    expect(api.post).not.toHaveBeenCalled()
  })

  it('站点此前已「未同步」→ 即使本次没改字段也弹（避免默默继续分叉）', async () => {
    const s = make({ editing: editSite({ manual_conf: true, conf_stale: true }) })
    await s.m.save()
    expect(s.saveAsk.value).toBe(true)
  })

  it('停用站点不弹二选一（enabled=false 时 apply 不下发，无需选择覆盖策略）', async () => {
    vi.mocked(api.patch).mockResolvedValue({} as never)
    vi.mocked(api.post).mockResolvedValue({ deployed: false } as never)
    const s = make({ editing: editSite({ manual_conf: true }) })
    s.form.value.enabled = false
    await s.m.save()
    expect(s.saveAsk.value).toBe(false)
    expect(api.patch).toHaveBeenCalled()
  })

  it('resumeSave(regenerate=true) → 关二选一、带 regen_conf、完成后交回 onSaved', async () => {
    vi.mocked(api.patch).mockResolvedValue({} as never)
    vi.mocked(api.post).mockResolvedValue({ regenerated: true } as never)
    const s = make({ editing: editSite({ manual_conf: true }) })
    s.saveAsk.value = true

    await s.m.resumeSave(true)

    expect(s.saveAsk.value).toBe(false)
    expect(vi.mocked(api.post).mock.calls.at(-1)![1]).toHaveProperty('regen_conf', true)
    expect(s.onSaved).toHaveBeenCalled()
  })

  it('resumeSave(regenerate=false) → 不带 regen_conf（「仅保存」刻意不动磁盘）', async () => {
    vi.mocked(api.patch).mockResolvedValue({} as never)
    vi.mocked(api.post).mockResolvedValue({ manual: true } as never)
    const s = make({ editing: editSite({ manual_conf: true }) })
    await s.m.resumeSave(false)

    expect(vi.mocked(api.post).mock.calls.at(-1)![1]).not.toHaveProperty('regen_conf')
    expect(s.onSaved).toHaveBeenCalledWith(expect.stringContaining('配置文件未覆盖'))
  })

  it('saveAskLead 说明文案带站点名，并解释两个按钮的差别', () => {
    const s = make({ editing: editSite({ name: 'blog' }) })
    expect(s.m.saveAskLead.value).toContain('「blog」处于手动维护')
    expect(s.m.saveAskLead.value).toContain('按表单重新生成')
    expect(s.m.saveAskLead.value).toContain('仅保存')
  })
})

describe('保存失败：错误落点', () => {
  it('字段级后端错误 → 落到对应字段并在模板 data-f 处展示（不写通用条）', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiError(40002, 400, 'validate failed', {
      field: 'redirect_target', reason: '目标 URL 不合法',
    }))
    const s = make()
    await s.m.save()

    expect(s.fieldErrs.value).toHaveProperty('redirectTarget')
    expect(s.formError.value).toBe('')
    expect(s.errSeq.value).toBe(1)
    expect(s.revealField).toHaveBeenCalledWith('redirectTarget')
    expect(s.busy.value).toBe(false)
    expect(s.onSaved).not.toHaveBeenCalled()
  })

  it('普通网络错误 → 落顶部通用条，错误序号递增（抖动动画重播）', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('boom'))
    const s = make()
    await s.m.save()
    expect(s.formError.value).toBe('请求失败，请稍后重试')
    expect(s.errSeq.value).toBe(1)
    expect(s.onSaved).not.toHaveBeenCalled()
  })

  it('resumeSave 失败同样走字段映射，不会把弹窗留在「保存中」', async () => {
    vi.mocked(api.patch).mockRejectedValue(new ApiError(50001, 400, 'path escape'))
    const s = make({ editing: editSite() })
    await s.m.resumeSave(true)
    expect(s.fieldErrs.value).toHaveProperty('root')
    expect(s.busy.value).toBe(false)
  })
})

describe('用已有证书：与后端 existing_cert_choice 同源的三来源判据', () => {
  it('paste 来源须成对粘贴 PEM，空白串等同未给', () => {
    const base = emptyForm()
    expect(base.certSource, '默认来源应为粘贴 PEM').toBe('paste')
    expect(existingCertFields(base).error).toContain('请粘贴证书 PEM 与私钥 PEM')
    expect(existingCertFields({ ...base, certPem: 'CERT-PEM', keyPem: 'KEY-PEM' }))
      .toMatchObject({
        cert_id: null, fullchain: null, key: null,
        cert_pem: 'CERT-PEM', key_pem: 'KEY-PEM', error: '',
      })
    expect(existingCertFields({ ...base, certPem: 'CERT-PEM' }).error).toContain('同时粘贴')
    expect(existingCertFields({ ...base, keyPem: 'KEY-PEM' }).error).toContain('同时粘贴')
    expect(existingCertFields({ ...base, certPem: '  ', keyPem: '  ' }).error).toContain('请粘贴')
  })

  it('path 须成对填写路径，list 必须选到证书；未选来源的残留字段一律 null', () => {
    const base = emptyForm()
    expect(existingCertFields({ ...base, certSource: 'path', fullchain: '/a/fullchain.pem', key: '/a/key.pem' }))
      .toMatchObject({ cert_id: null, fullchain: '/a/fullchain.pem', key: '/a/key.pem', cert_pem: null, key_pem: null, error: '' })
    expect(existingCertFields({ ...base, certSource: 'path', fullchain: '/a/fullchain.pem' }).error).toContain('成对')
    expect(existingCertFields({ ...base, certSource: 'path', key: '/a/key.pem' }).error).toContain('成对')
    expect(existingCertFields({ ...base, certSource: 'path' }).error).toContain('成对填写')
    expect(existingCertFields({ ...base, certSource: 'list' }).error).toContain('请从证书列表选择')
    expect(existingCertFields({ ...base, certSource: 'list', certId: 7 }))
      .toMatchObject({ cert_id: 7, fullchain: null, key: null, cert_pem: null, key_pem: null, error: '' })
    // 切换来源后旧值仍在表单里也不得混进提交体：只认 certSource 指向的那一组
    expect(existingCertFields({
      ...base, certSource: 'list', certId: 7,
      certPem: 'OLD-CERT', keyPem: 'OLD-KEY', fullchain: '/old/fullchain.pem', key: '/old/key.pem',
    })).toMatchObject({ cert_id: 7, cert_pem: null, key_pem: null, fullchain: null, key: null, error: '' })
  })

  it('新建态选 existing 且录入不合法时，错误落在 certId 字段且不发请求', async () => {
    const s = make()
    s.form.value.autoSsl = 'existing'
    await s.m.save()
    expect(s.fieldErrs.value.certId).toContain('请粘贴证书 PEM 与私钥 PEM')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('新建态选 existing + 证书列表选中时提交 cert_id，其余来源字段为 null', async () => {
    vi.mocked(api.post).mockImplementation(async (url: string) =>
      url === API.sites.create() ? editSite({ id: 9 }) : {},
    )
    const s = make()
    s.form.value.autoSsl = 'existing'
    s.form.value.certSource = 'list'
    s.form.value.certId = 7
    await s.m.save()
    const applyCall = vi.mocked(api.post).mock.calls.find(([u]) => u === API.sites.sslApply(9))
    expect(applyCall?.[1]).toMatchObject({
      method: 'existing', cert_id: 7, fullchain: null, key: null, cert_pem: null, key_pem: null,
    })
  })

  it('新建态选 existing + 手填成对路径时提交 fullchain/key', async () => {
    vi.mocked(api.post).mockImplementation(async (url: string) =>
      url === API.sites.create() ? editSite({ id: 9 }) : {},
    )
    const s = make()
    s.form.value.autoSsl = 'existing'
    s.form.value.certSource = 'path'
    s.form.value.fullchain = '/etc/ssl/certs/a.crt'
    s.form.value.key = '/etc/ssl/private/a.key'
    await s.m.save()
    const applyCall = vi.mocked(api.post).mock.calls.find(([u]) => u === API.sites.sslApply(9))
    expect(applyCall?.[1]).toMatchObject({
      method: 'existing', cert_id: null, fullchain: '/etc/ssl/certs/a.crt', key: '/etc/ssl/private/a.key',
      cert_pem: null, key_pem: null,
    })
  })

  it('新建态选 existing + 粘贴 PEM 时提交 cert_pem/key_pem，成功后清空前端私钥文本', async () => {
    vi.mocked(api.post).mockImplementation(async (url: string) =>
      url === API.sites.create() ? editSite({ id: 9 }) : {},
    )
    const s = make()
    s.form.value.autoSsl = 'existing'
    s.form.value.certPem = '-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----'
    s.form.value.keyPem = '-----BEGIN PRIVATE KEY-----\nBBB\n-----END PRIVATE KEY-----'
    await s.m.save()
    const applyCall = vi.mocked(api.post).mock.calls.find(([u]) => u === API.sites.sslApply(9))
    expect(applyCall?.[1]).toMatchObject({
      method: 'existing', cert_id: null, fullchain: null, key: null,
      cert_pem: '-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----',
      key_pem: '-----BEGIN PRIVATE KEY-----\nBBB\n-----END PRIVATE KEY-----',
    })
    expect(s.form.value.keyPem, '私钥文本提交后不得留在前端内存').toBe('')
    expect(s.form.value.certPem).toBe('')
  })
})

describe('源码接线守卫：SiteFormDialog 必须真的走 useSiteSave', () => {
  const src = readFileSync('src/components/SiteFormDialog.vue', 'utf8')

  it('导入并调用约定接口，把保存所需的状态全部注入', () => {
    expect(src).toContain("from '@/composables/useSiteSave'")
    expect(src).toContain('useSiteSave({')
    expect(src).toContain('onSaved: (msg) => { closeModal(); emit(\'reload\', false); toast(msg) }')
  })

  it('旧实现没有残留（本地再抄一份 save/commitSave 会让守卫语义分叉）', () => {
    expect(src).not.toContain('async function save()')
    expect(src).not.toContain('async function commitSave(')
    expect(src).not.toContain('function mapSaveError(')
    expect(src).not.toContain("from '@/composables/siteSaveError'")
  })

  it('★ 负向自检：删掉调用后接线判据确实会红', () => {
    const broken = src.replace('useSiteSave({', 'undefined({')
    expect(broken).not.toContain('useSiteSave({')
  })
})
