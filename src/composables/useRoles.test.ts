/**
 * 角色与权限分区（从 SettingsView 抽离后单测）。
 *
 * 重点钉住三条防呆：授予自己没有的权限必须拒、没改动不发请求、
 * 删除失败不静默（后端会拒绝仍被引用的角色）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/client', () => ({
  api: { post: vi.fn(), patch: vi.fn(), del: vi.fn() },
  errorText: vi.fn((e: unknown) => `E:${String(e)}`),
}))
vi.mock('@/api/endpoints', () => ({
  API: {
    roles: { create: () => '/roles', item: (n: string) => `/roles/${n}` },
  },
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))
// 只替换加载器，missingFromGranted 用真实现（防提权判据不能自己重写一份）
vi.mock('@/composables/roleCatalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/composables/roleCatalog')>()),
  loadRoleCatalog: vi.fn(),
}))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { loadRoleCatalog } = await import('@/composables/roleCatalog')
const { useRoles } = await import('./useRoles')
const { useAuthStore } = await import('@/stores/auth')

function make(perms: string[] = ['user.manage', 'settings.manage']) {
  const auth = useAuthStore()
  auth.me = { user: 'admin', role: 'owner', permissions: perms, allowed_roots: [], tier: 'standard' }
  return useRoles()
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  vi.mocked(loadRoleCatalog).mockResolvedValue({
    roles: [{ name: 'ops', permissions: ['user.manage'], builtin: false }],
    knownPermissions: ['user.manage', 'settings.manage'],
  } as never)
})

describe('loadRoles', () => {
  it('无 user.manage 权限直接跳过（不白跑一次 403）', async () => {
    const m = make([])
    await m.loadRoles()
    expect(loadRoleCatalog).not.toHaveBeenCalled()
  })

  it('有权限时回填角色与已知权限清单', async () => {
    const m = make()
    await m.loadRoles()
    expect(m.roles.value).toHaveLength(1)
    expect(m.knownPerms.value).toContain('settings.manage')
    expect(m.rolesLoaded.value).toBe(true)
  })

  it('加载失败记在本分区', async () => {
    vi.mocked(loadRoleCatalog).mockRejectedValue(new Error('500'))
    const m = make()
    await m.loadRoles()
    expect(m.roleErr.value).toBe('E:Error: 500')
  })
})

describe('createRole', () => {
  it('缺名字或缺权限：直接拒，不发请求', async () => {
    const m = make()
    await m.createRole()
    expect(api.post).not.toHaveBeenCalled()
    expect(m.roleErr.value).toContain('至少一项权限')
  })

  it('成功后清空表单并刷新清单', async () => {
    vi.mocked(api.post).mockResolvedValue(undefined)
    const m = make()
    m.roleName.value = ' dev '
    m.rolePerms.value = ['user.manage']
    await m.createRole()
    expect(api.post).toHaveBeenCalledWith('/roles', { name: 'dev', permissions: ['user.manage'] })
    expect(m.roleName.value).toBe('')
    expect(loadRoleCatalog).toHaveBeenCalled()
  })
})

describe('saveEditPermissions：防提权与无改动', () => {
  it('授予自己没有的权限：拒，不发 PATCH', async () => {
    const m = make(['user.manage'])
    m.startEditPermissions({ name: 'ops', permissions: ['user.manage'], builtin: false } as never)
    m.editPerms.value = ['user.manage', 'settings.manage']
    await m.saveEditPermissions()
    expect(api.patch).not.toHaveBeenCalled()
    expect(m.editErr.value).toContain('settings.manage')
  })

  it('一项都不留：拒', async () => {
    const m = make()
    m.startEditPermissions({ name: 'ops', permissions: ['user.manage'], builtin: false } as never)
    m.editPerms.value = []
    await m.saveEditPermissions()
    expect(m.editErr.value).toContain('至少')
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('没改动就保存：如实说「未改动」，不发 PATCH', async () => {
    const m = make()
    m.startEditPermissions({ name: 'ops', permissions: ['user.manage'], builtin: false } as never)
    await m.saveEditPermissions()
    expect(api.patch).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('权限未改动')
    expect(m.editRole.value).toBeNull()
  })

  it('有改动且合法：PATCH 到该角色并刷新', async () => {
    vi.mocked(api.patch).mockResolvedValue(undefined)
    const m = make()
    m.startEditPermissions({ name: 'ops', permissions: ['user.manage'], builtin: false } as never)
    m.editPerms.value = ['user.manage', 'settings.manage']
    await m.saveEditPermissions()
    expect(api.patch).toHaveBeenCalledWith('/roles/ops', {
      permissions: ['user.manage', 'settings.manage'],
    })
    expect(loadRoleCatalog).toHaveBeenCalled()
  })
})

describe('deleteRole', () => {
  it('成功：关闭确认框并刷新', async () => {
    vi.mocked(api.del).mockResolvedValue(undefined)
    const m = make()
    m.delRole.value = 'ops'
    await m.deleteRole('ops')
    expect(m.delRole.value).toBeNull()
    expect(loadRoleCatalog).toHaveBeenCalled()
  })

  it('失败：错误如实显示（角色仍被用户引用时后端会拒）', async () => {
    vi.mocked(api.del).mockRejectedValue(new Error('仍被引用'))
    const m = make()
    await m.deleteRole('ops')
    expect(m.roleErr.value).toBe('E:Error: 仍被引用')
  })
})
