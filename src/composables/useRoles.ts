/**
 * 设置页「角色与权限（RBAC）」分区（从 SettingsView 抽离，2026-12-09）。
 *
 * 安全判断全在后端：防提权（权限必须是自身权限的子集）、内置角色名保留、
 * 被用户引用的角色不可删。前端只把后端给的 known_permissions 渲染成勾选项，
 * **绝不自己发明权限名**——前端多一个后端不认的名字，只会得到一次 400。
 *
 * 为什么要给「编辑」而不是只给「删除重建」：后端删角色时会拒绝「仍被用户引用」
 * 的角色，所以权限写错的自定义角色**实际改不动**——只能先把人都挪走再删再建。
 * 后端 PATCH /roles/{name} 一直是通的。
 */
import { ref, computed } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { toast } from '@/composables/useToast'
import { loadRoleCatalog, missingFromGranted, type RoleRow } from '@/composables/roleCatalog'

export function useRoles() {
  const auth = useAuthStore()

  const roles = ref<RoleRow[]>([])
  const rolesLoaded = ref(false)
  const knownPerms = ref<string[]>([])
  const roleName = ref('')
  const rolePerms = ref<string[]>([])
  const roleBusy = ref(false)
  const roleErr = ref('')
  const canRoles = computed(() => auth.can('user.manage'))

  /** 权限明细展开：点角色行 / 行内「权限」按钮切换。默认收起，避免 28 项铺满表格。 */
  const expandedRole = ref<string | null>(null)

  /** 正在编辑权限的自定义角色名（null = 未在编辑） */
  const editRole = ref<string | null>(null)
  const editPerms = ref<string[]>([])
  /** 编辑态的刷新基准：用于判断「没改就点保存」并给出准确反馈（而不是一律报成功） */
  const editBaseline = ref<string[]>([])
  const editErr = ref('')

  /** 该角色里当前登录者没有的权限（非空 ⇒ 后端 check_permissions 会 400） */
  function missingFor(perms: string[]): string[] {
    return missingFromGranted(perms, auth.me?.permissions ?? [])
  }

  async function loadRoles() {
    if (!canRoles.value) return
    try {
      // 与新建用户弹窗共用同一个加载器：两处各写一份解析，就会出现「这里能看到
      // 自定义角色、那里看不到」的漂移（正是本次的根因形态）。
      const cat = await loadRoleCatalog()
      roles.value = cat.roles
      knownPerms.value = cat.knownPermissions
    } catch (e) { roleErr.value = errorText(e) }
    finally { rolesLoaded.value = true }
  }

  async function createRole() {
    if (!roleName.value.trim() || !rolePerms.value.length) {
      roleErr.value = '需要角色名与至少一项权限'
      return
    }
    roleBusy.value = true; roleErr.value = ''
    try {
      await api.post(API.roles.create(), { name: roleName.value.trim(), permissions: rolePerms.value })
      roleName.value = ''; rolePerms.value = []
      await loadRoles()
    } catch (e) { roleErr.value = errorText(e) }
    finally { roleBusy.value = false }
  }

  /** 进入权限编辑：以当前落库权限为基准，取消时直接丢弃草稿 */
  function startEditPermissions(r: RoleRow) {
    editErr.value = ''
    editRole.value = r.name
    editPerms.value = [...r.permissions]
    editBaseline.value = [...r.permissions].sort()
  }

  function cancelEditPermissions() {
    editRole.value = null
    editPerms.value = []
    editBaseline.value = []
    editErr.value = ''
  }

  /** 保存角色权限（PATCH /roles/{name}） */
  async function saveEditPermissions() {
    const name = editRole.value
    if (!name) return
    if (!editPerms.value.length) { editErr.value = '至少要保留一项权限'; return }
    const missing = missingFor(editPerms.value)
    if (missing.length) {
      editErr.value = `不能授予自己不具备的权限：${missing.join('、')}`
      return
    }
    const same = [...editPerms.value].sort().join(',') === editBaseline.value.join(',')
    if (same) { cancelEditPermissions(); toast('权限未改动'); return }
    roleBusy.value = true; editErr.value = ''
    try {
      await api.patch(API.roles.item(name), { permissions: editPerms.value })
      cancelEditPermissions()
      await loadRoles()
      toast(`角色 ${name} 的权限已更新`)
    } catch (e) { editErr.value = errorText(e) }
    finally { roleBusy.value = false }
  }

  /** 待删除角色（审计 U5：window.confirm → ConfirmDialog） */
  const delRole = ref<string | null>(null)

  async function deleteRole(name: string) {
    roleErr.value = ''
    try {
      await api.del(API.roles.item(name))
      delRole.value = null
      await loadRoles()
    } catch (e) { delRole.value = null; roleErr.value = errorText(e) }
  }

  return {
    roles, rolesLoaded, knownPerms, roleName, rolePerms, roleBusy, roleErr, canRoles,
    expandedRole, editRole, editPerms, editBaseline, editErr, delRole,
    missingFor, loadRoles, createRole, startEditPermissions, cancelEditPermissions,
    saveEditPermissions, deleteRole,
  }
}
