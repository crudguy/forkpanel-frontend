<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { CAP, fmtDateTime, roleLabel } from '@/api/types'
import EmptyState from '@/components/EmptyState.vue'
import Icon from '@/components/Icon.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import { useModal } from '@/composables/useModal'
import { useAsync } from '@/composables/useAsync'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import SortTh from '@/components/SortTh.vue'
import TablePager from '@/components/TablePager.vue'
import { useTableControls, type SortColumn } from '@/composables/useTableControls'
import { matchFields } from '@/composables/listSearch'
import {
  loadRoleCatalog, assignableRoles, missingFromGranted, roleOptionLabel,
  type RoleCatalog, type RoleRow,
} from '@/composables/roleCatalog'

/** 对应后端 `UserOut`（routes/users.rs）。此前用 `any[]`，字段拼写错误无从发现。 */
interface UserOut {
  id: number
  username: string
  role: string
  /** 目录作用域：文件与站点操作被限制在这些根内 */
  allowed_roots: string[]
  /** MFA 是否已启用：后端由 mfa_enabled_at IS NOT NULL 派生，与 /auth/me 口径一致 */
  mfa_enabled: boolean
  disabled: boolean
  last_login_at: number | null
}

/** PATCH /users/{id} 的请求体：口令留空=不改，故 `password` 可选。 */
interface UserPatchBody {
  role: string
  allowed_roots: string[]
  disabled: boolean
  password?: string
}

const auth = useAuthStore()
const users = ref<UserOut[]>([])
const { loading, error, run } = useAsync(true)

// 全站表格约定：分页 + 排序走 useTableControls，页脚用 <TablePager>。
// 用户表按字段排序：文本列 localeCompare 升序、布尔/时间列按语义；默认按用户名升序。
const userSortCols: SortColumn<UserOut>[] = [
  { key: 'username', dir: 'asc', compare: (a, b) => (a.username ?? '').localeCompare(b.username ?? '') },
  { key: 'role', dir: 'asc', compare: (a, b) => (a.role ?? '').localeCompare(b.role ?? '') },
  { key: 'allowed_roots', dir: 'asc', compare: (a, b) => (a.allowed_roots || []).join(', ').localeCompare((b.allowed_roots || []).join(', ')) },
  { key: 'disabled', dir: 'asc', compare: (a, b) => Number(a.disabled) - Number(b.disabled) },
  { key: 'mfa_enabled', dir: 'asc', compare: (a, b) => Number(a.mfa_enabled) - Number(b.mfa_enabled) },
  { key: 'last_login_at', dir: 'desc', compare: (a, b) => (a.last_login_at ?? 0) - (b.last_login_at ?? 0) },
]
/**
 * 列表本地检索：用户名 / 角色（含中文显示名）/ 目录白名单都是表里可见的字段。
 * 目录白名单常是路径，搜「/srv」能快速找出被限制在该目录的用户。
 */
const q = ref('')
const filteredUsers = computed(() => users.value.filter(u => matchFields(q.value, [
  u.username, u.role, roleLabel(u.role), ...(u.allowed_roots ?? []),
])))
const { size, page, pageCount, pageRows, total, sortDir, toggleSort, changeSize, gotoPage, isSorted } =
  useTableControls<UserOut>({
    rows: filteredUsers, defaultSize: 100, defaultSort: { key: 'username', dir: 'asc' }, columns: userSortCols,
    persistKey: 'users.list',
  })
/** 改搜索词回第一页 */
watch(q, () => { page.value = 1 })

// ⚠ 这里**不再写死**角色数组。原先固定 ['admin','operator','viewer']，导致在
//   「设置 → 角色权限」建出的自定义角色永远无法指派给账号（后端
//   ensure_role_assignable 本来就认自定义角色，是前端没去读）。
//   现在选项来自 GET /roles，与设置页同一份目录。
const roleCatalog = ref<RoleCatalog | null>(null)
const roleCatalogErr = ref('')
const roleOptions = computed(() => assignableRoles(roleCatalog.value))
const canManage = computed(() => auth.enabled(CAP.USER_MANAGE, 'user.manage'))

/** 当前表单选中角色的权限集合（用于在选项下方回显"这个角色到底能给到什么"）。 */
const selectedRole = computed<RoleRow | null>(() =>
  roleOptions.value.find(r => r.name === form.value.role) ?? null)
/** 选中角色里当前登录者自己没有的权限：非空 ⇒ 后端必 400，前端先拦。 */
const selectedMissing = computed(() =>
  missingFromGranted(selectedRole.value?.permissions ?? [], auth.me?.permissions ?? []))
const roleAssignable = computed(() => !!selectedRole.value && selectedMissing.value.length === 0)

async function loadRoleCatalogForForm() {
  roleCatalogErr.value = ''
  try {
    roleCatalog.value = await loadRoleCatalog()
  } catch (e) {
    roleCatalogErr.value = errorText(e)
    return
  }
  // 默认选中：优先 operator（内置、权限最小可用集），没有则取第一个可分配角色。
  // 编辑态不动 form.role——它来自被编辑用户当前的角色。
  if (!editing.value && !roleOptions.value.some(r => r.name === form.value.role)) {
    form.value.role = roleOptions.value.some(r => r.name === 'operator')
      ? 'operator' : (roleOptions.value[0]?.name ?? '')
  }
}

// 弹窗：新建 / 编辑共用
const editing = ref<UserOut | null>(null)
const showModal = ref(false)
// Esc 关闭 + Tab 焦点陷阱 + 打开聚焦 + 关闭后焦点返还（此前本弹窗无 role="dialog"、
// 无 Esc、无焦点管理）。X / 点遮罩 / 取消按钮统一走 closeUserModal。
const userBox = ref<HTMLElement | null>(null)
const { close: closeUserModal } = useModal(() => showModal.value, userBox, () => { showModal.value = false })
const form = ref({ username: '', password: '', role: 'operator', rootsText: '', disabled: false })
const saving = ref(false)
const formErr = ref('')
/** 字段级校验错误：就近显示在对应输入框下方；formErr 只留给服务端错误。 */
const fieldErrors = ref<Partial<Record<'username' | 'password', string>>>({})

// 删除确认
const delTarget = ref<UserOut | null>(null)
// 删除确认框自己的错误位：页面级 error 在遮罩后面，用户只看到「点了没反应」
const delErr = ref('')

async function load() {
  await run(
    async () => {
      // 后端 GET /users 返回**裸数组** UserOut[]（不是包装对象）
      users.value = (await api.get<UserOut[]>(API.users.list())) ?? []
    },
    (e) => { error.value = errorText(e) },
  )
}

function openCreate() {
  editing.value = null
  form.value = { username: '', password: '', role: 'operator', rootsText: '', disabled: false }
  formErr.value = ''; fieldErrors.value = {}
  showModal.value = true
  // 每次打开都重拉：设置页可能刚建/改了角色，用缓存会让人选了旧清单。
  loadRoleCatalogForForm()
}
function openEdit(u: UserOut) {
  editing.value = u
  form.value = {
    username: u.username, password: '', role: u.role,
    rootsText: (u.allowed_roots || []).join(', '), disabled: u.disabled,
  }
  formErr.value = ''; fieldErrors.value = {}
  showModal.value = true
  loadRoleCatalogForForm()
}

// P1：新建用户必须校验用户名非空 + 口令强度（与占位文案「≥10 位含两类」一致）；
// 编辑时口令留空=不改，填了也要满足强度。提交前在 save() 内兜底，按钮同步禁用。
function pwStrong(p: string): boolean {
  if (p.length < 10) return false
  let cls = 0
  if (/[a-z]/.test(p)) cls++
  if (/[A-Z]/.test(p)) cls++
  if (/[0-9]/.test(p)) cls++
  if (/[^a-zA-Z0-9]/.test(p)) cls++
  return cls >= 2
}
const formValid = computed(() => {
  if (!form.value.username.trim() || form.value.username.trim().length > 64) return false
  // 角色必须是可选（目录里存在）且不超出自己权限的：否则后端必 400。
  if (!roleAssignable.value) return false
  if (!editing.value) {
    if (!pwStrong(form.value.password)) return false
  } else if (form.value.password && !pwStrong(form.value.password)) {
    return false
  }
  return true
})

async function save() {
  saving.value = true; formErr.value = ''; fieldErrors.value = {}
  // 双保险：即便按钮被绕过也拦截非法提交。判定与文案不变，只把提示落到对应输入框。
  if (!form.value.username.trim()) { fieldErrors.value.username = '用户名不能为空'; saving.value = false; return }
  if (!editing.value && !pwStrong(form.value.password)) { fieldErrors.value.password = '密码至少 10 位且含两类字符'; saving.value = false; return }
  if (editing.value && form.value.password && !pwStrong(form.value.password)) { fieldErrors.value.password = '密码至少 10 位且含两类字符'; saving.value = false; return }
  // 角色必须已从后端目录加载出来，且不超出自身权限。放这里而不是只靠按钮禁用：
  // 页面上的禁用只是提示，判定与拒绝仍在后端 ensure_no_escalation。
  if (!form.value.role) { formErr.value = '请选择角色'; saving.value = false; return }
  if (!roleAssignable.value) {
    formErr.value = selectedMissing.value.length
      ? `不能分配权限超出自己的账号（该角色需要 ${selectedMissing.value.join('、')}）`
      : '所选角色不可用，请刷新后重试'
    saving.value = false; return
  }
  const roots = form.value.rootsText.split(',').map(s => s.trim()).filter(Boolean)
  try {
    if (editing.value) {
      const body: UserPatchBody = { role: form.value.role, allowed_roots: roots, disabled: form.value.disabled }
      if (form.value.password) body.password = form.value.password
      await api.patch(API.users.patch(editing.value.id), body)
    } else {
      await api.post(API.users.create(), {
        username: form.value.username.trim(), password: form.value.password,
        role: form.value.role, allowed_roots: roots,
      })
    }
    showModal.value = false
    load()
  } catch (e) { formErr.value = errorText(e) }
  finally { saving.value = false }
}
function askDelete(u: UserOut) { delErr.value = ''; delTarget.value = u }
async function doDelete() {
  if (!delTarget.value) return
  delErr.value = ''
  try {
    await api.del(API.users.remove(delTarget.value.id))
    delTarget.value = null
    load()
  } catch (e) { delErr.value = errorText(e) }
}
onMounted(() => { if (canManage.value) load() })
</script>

<template>
  <div class="list-fill">
    <EmptyState v-if="!canManage" title="无用户管理权限" reason="需要 user.manage 权限" />

    <template v-else>
      <p v-if="error" class="err" role="alert">{{ error }}<button class="btn-ghost btn-sm err-retry" type="button" @click="load">重试</button></p>
      <div v-else-if="loading" class="skeleton box" />
      <!-- 动作收进卡片顶栏（同 ProcessesView 范式）：去掉只放两个按钮的页面级
           page-head 横条，主操作紧贴它操作的表；横滚交给内部 .t-scroll。
           无权限态下这张表本就不渲染，按钮随之不出现。 -->
      <div v-else class="card flush toolbar-card list-card">
        <div class="card-toolbar">
          <Icon name="users" :size="16" />
          <span class="count">
            <template v-if="q.trim()">找到 {{ filteredUsers.length }} / 共 {{ users.length }} 个用户</template>
            <template v-else>共 {{ users.length }} 个用户</template>
          </span>
          <span class="spacer" />
          <input v-model="q" class="filter" type="search" autocomplete="off" placeholder="搜索用户名 / 角色…"
            aria-label="搜索用户" />
          <button v-if="q" class="btn-ghost btn-sm" type="button" title="清空搜索" @click="q = ''">清空</button>
          <button class="btn-primary" :disabled="loading || !canManage"
        :title="canManage ? '' : '无 user.manage 权限'" @click="openCreate">
            <Icon name="user-plus" :size="14" /> 新建用户
          </button>
          <RefreshBtn :disabled="loading" sm @click="load" />
        </div>
        <div class="t-scroll">
        <table class="fixed" v-table-nav>
          <colgroup>
            <col class="w-uname" /><col class="w-urole" /><col class="w-uroots" /><col class="w-ustate" /><col class="w-umfa" /><col class="w-ulogin" /><col class="w-uacts" />
          </colgroup>
          <thead><tr>
            <SortTh label="用户名" :active="isSorted('username')" :dir="sortDir" @sort="toggleSort('username')" />
            <SortTh label="角色" :active="isSorted('role')" :dir="sortDir" @sort="toggleSort('role')" />
            <SortTh label="目录白名单" :active="isSorted('allowed_roots')" :dir="sortDir" @sort="toggleSort('allowed_roots')" />
            <SortTh label="状态" :active="isSorted('disabled')" :dir="sortDir" @sort="toggleSort('disabled')" />
            <SortTh label="MFA" :active="isSorted('mfa_enabled')" :dir="sortDir" @sort="toggleSort('mfa_enabled')" />
            <SortTh label="最后登录" :active="isSorted('last_login_at')" :dir="sortDir" @sort="toggleSort('last_login_at')" />
            <!-- 操作列表头必须带文字：此前是空 `<th />`，本列 150px 又只有行内按钮撑着，
                 全新安装（只有 owner 行、按钮不渲染）时「最后登录」右侧就是一整条
                 无名空白，看起来像表格没铺满容器。与站点/证书/进程页一致，标注「操作」。 -->
            <th scope="col" class="uacts">操作</th>
          </tr></thead>
          <tbody>
            <tr v-for="u in pageRows" :key="u.id">
              <td class="ellipsis" :title="u.username">{{ u.username }}</td>
              <td>
                <span class="badge">{{ roleLabel(u.role) }}</span>
                <span v-if="u.role === 'owner'" class="badge"
                      title="首启向导创建的初始管理员账号，受保护：不可删除、不可禁用">引导账号</span>
              </td>
              <td class="muted ellipsis" :title="(u.allowed_roots || []).join(', ') || '不限制目录'">{{ (u.allowed_roots || []).join(', ') || '不限制目录' }}</td>
              <td><span class="badge" :class="u.disabled ? 'badge-danger' : 'badge-ok'">{{ u.disabled ? '已禁用' : '正常' }}</span></td>
              <td><span class="badge" :class="u.mfa_enabled ? 'badge-ok' : 'badge-warn'">{{ u.mfa_enabled ? '已启用' : '未启用' }}</span></td>
              <td class="muted">{{ u.last_login_at ? fmtDateTime(u.last_login_at) : '从未登录' }}</td>
              <td class="nowrap uacts">
                <!-- owner 行没有任何可执行动作（受保护，下面两个按钮都不渲染）。
                     留空会让这一列看起来是一块无名空白，显式给一个「—」。 -->
                <span v-if="u.role === 'owner'" class="muted"
                      title="引导账号受保护：不可编辑、不可删除">—</span>
                <button v-if="u.role !== 'owner'" class="btn-ghost btn-sm" :disabled="!canManage"
          :title="canManage ? '' : '无 user.manage 权限'" aria-label="编辑" @click="openEdit(u)">
                  <Icon name="edit" :size="14" /><span class="tool-label">编辑</span>
                </button>
                <button v-if="u.role !== 'owner'" class="btn-ghost btn-sm danger" :disabled="!canManage"
          :title="canManage ? '' : '无 user.manage 权限'" aria-label="删除" @click="askDelete(u)">
                  <Icon name="trash" :size="14" /><span class="tool-label">删除</span>
                </button>
              </td>
            </tr>
            <!-- colspan 必须等于表头列数（用户名/角色/目录白名单/状态/MFA/最后登录/操作 = 7）。
                 此前写 5，空列表时 EmptyState 只占前 5 列，最后一列留空。 -->
            <tr v-if="!pageRows.length"><td colspan="7">
              <EmptyState :title="q.trim() ? `没有匹配「${q.trim()}」的用户` : '无用户'"
                :hint="q.trim() ? '换个关键词，或清空搜索查看全部用户。' : undefined">
                <template v-if="q.trim()" #cta>
                  <button class="btn-ghost" type="button" @click="q = ''">清空搜索</button>
                </template>
              </EmptyState>
            </td></tr>
          </tbody>
        </table>
        </div>
        <TablePager :total="total" :page="page" :size="size" :page-count="pageCount"
          @update:page="gotoPage" @update:size="changeSize" />
      </div>
    </template>

    <!-- 新建 / 编辑弹窗 -->
    <Teleport to="body">
    <div v-if="showModal" class="mask" @click.self="closeUserModal">
      <div ref="userBox" class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <Icon :name="editing ? 'edit' : 'user-plus'" :size="16" />
          <h3 class="modal-title">{{ editing ? '编辑用户' : '新建用户' }}</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="closeUserModal">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <!-- 服务端 / 归属不到输入框的错误走整段条；字段校验见各输入框下方。 -->
        <p v-if="formErr" class="err-bar" role="alert">{{ formErr }}</p>
        <div class="field">
          <label>用户名</label>
          <!-- autocomplete 必须显式声明：Chrome 把无 autocomplete 的"用户名+密码"对当登录表单，
               会把记住的 admin/密码填进弹窗，连带把搜索框也拖下水（截图实测）。
               用户名用 off，密码用 new-password（标准的"非登录表单"信号）。 -->
          <input v-model="form.username" autocomplete="off" :disabled="!!editing" :placeholder="editing ? '' : '登录名，1-64 字符'" />
          <span v-if="fieldErrors.username" class="field-err" role="alert">{{ fieldErrors.username }}</span>
        </div>
        <div class="field">
          <label>{{ editing ? '重置密码（留空不改）' : '密码' }}</label>
          <input v-model="form.password" type="password" autocomplete="new-password" :placeholder="editing ? '留空则保持原密码' : '至少 10 位，含两类字符'" />
          <span v-if="fieldErrors.password" class="field-err" role="alert">{{ fieldErrors.password }}</span>
        </div>
        <div class="field">
          <label>角色</label>
          <select v-model="form.role" :disabled="!roleOptions.length">
            <option v-if="!roleOptions.length" value="">（角色清单加载中…）</option>
            <option v-for="r in roleOptions" :key="r.name" :value="r.name"
              :disabled="missingFromGranted(r.permissions, auth.me?.permissions ?? []).length > 0">
              {{ roleOptionLabel(r) }} · {{ r.permissions.length }} 项权限{{ missingFromGranted(r.permissions, auth.me?.permissions ?? []).length ? '（超出你的权限）' : '' }}
            </option>
          </select>
          <p v-if="roleCatalogErr" class="field-err" role="alert">角色清单加载失败：{{ roleCatalogErr }}</p>
        </div>
        <!-- 选中角色的权限明细：不给这层回显，用户是"看不见权限在授权"的。
             权限项直接来自后端 known_permissions 口径（角色定义里就是这些名字），
             其中标了「你也没有」的项后端必拒，这里先讲清楚。 -->
        <div v-if="selectedRole" class="field role-perms">
          <label>该角色的权限（{{ selectedRole.permissions.length }} 项）</label>
          <div class="perm-tags">
            <code v-for="p in selectedRole.permissions" :key="p"
              :class="{ missing: selectedMissing.includes(p) }"
              :title="selectedMissing.includes(p) ? '你自身没有该权限，无法分配此角色' : p">{{ p }}</code>
          </div>
          <p v-if="selectedMissing.length" class="field-err" role="alert">
            该角色包含你自身没有的权限（{{ selectedMissing.join('、') }}），无法分配
          </p>
        </div>
        <div class="field">
          <label>目录白名单（逗号分隔，留空=不限制目录）</label>
          <textarea v-model="form.rootsText" rows="2" placeholder="/srv/www,/var/backups" />
        </div>
        <div v-if="editing" class="field row">
          <div class="switch-row">
            <label class="switch"><input type="checkbox" v-model="form.disabled" /><i></i></label>
            <span class="switch-label" @click="form.disabled = !form.disabled">禁用该账号</span>
          </div>
        </div>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" :disabled="saving" @click="closeUserModal">取消</button>
            <button class="btn-primary" :disabled="saving || !formValid"
              :title="formValid ? '' : '用户名必填；新建需填强度达标（≥10 位含两类）的口令'" @click="save">
              {{ saving ? '保存中…' : '保存' }}
            </button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <ConfirmDialog :open="!!delTarget" danger title="删除用户"
      :detail="delTarget ? `将删除 ${delTarget.username}（${delTarget.role}），其登录会话会立即失效。` : ''"
      @confirm="doDelete" @cancel="delErr = ''; delTarget = null">
      <p v-if="delErr" class="err-bar form-msg" role="alert">{{ delErr }}</p>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
/* 弹窗外观统一取 main.css 的公共 .mask / .modal（原 .box 是本页独有的一套，已废弃） */
.cmd { background: var(--c-bg); border: 1px solid var(--c-border); border-radius: var(--radius-sm);
       padding: 12px 14px; font-family: var(--mono); font-size: var(--fs-13); color: var(--c-primary); margin: 10px 0; }
.nowrap { white-space: nowrap; }
.muted { color: var(--c-text-dim); }
.badge-ok { color: var(--c-ok); }
.badge-danger { color: var(--c-danger); }


/* 标题行（.modal-head）/ 关闭按钮（.modal-close）/ 操作条（.modal-actions）统一取 main.css，
   本页不再保留 .m-head / .m-acts 私有副本（与全站弹窗漂移） */
.field { margin-bottom: 14px; }
.field > label { display: block; font-size: var(--fs-12-5); color: var(--c-text-dim); margin-bottom: 6px; }
.field input, .field select, .field textarea {
  width: 100%; background: var(--c-bg); border: 1px solid var(--c-border); color: var(--c-text);
  border-radius: var(--radius-sm); padding: 9px 11px; font-size: var(--fs-13-5); font-family: inherit; }
.field textarea { resize: vertical; }
.role-perms { margin-top: -4px; }
.perm-tags { display: flex; flex-wrap: wrap; gap: 5px; }
.perm-tags code {
  font-family: var(--mono); font-size: var(--fs-12);
  padding: 2px 6px; border-radius: var(--radius-chip);
  background: var(--c-bg); border: 1px solid var(--c-border); color: var(--c-text-dim);
}
.perm-tags code.missing { border-color: var(--c-danger); color: var(--c-danger); }
.field-err { color: var(--c-danger); font-size: var(--fs-12-5); margin: 5px 0 0; }
.field.row { display: flex; align-items: center; }
/* 本页开关现已统一走 main.css 全局 .switch（42×24，input+i 结构）。
   外层 .switch-row 仅作行容器，文字单独 @click 切换，避免嵌套 <label> 关联歧义。 */
.switch-row { display: flex; align-items: center; gap: 8px; cursor: pointer; }
.switch-label { cursor: pointer; }
/* 用户表显式列宽（与站点/进程页统一范式：table-layout:fixed + colgroup）。
   目录白名单为唯一弹性列（可能很长），ellipsis 截断、完整值走 title。 */
.w-uname { width: 11%; }
.w-urole { width: 12.5%; }
.w-uroots { width: auto; }    /* 弹性列 */
.w-ustate { width: 7%; }
.w-umfa { width: 8.5%; }
.w-ulogin { width: 14%; }
.w-uacts { width: 160px; }    /* 编辑 + 删除两个「图标+文字」按钮：2×61 + 6 间距 + 26 内边距 = 154 */
/* ≤1400 由全局 .tool-label 收字：2×29 + 6 + 26 = 90，取 100。 */
@media (max-width: 1400px) {
  .w-uacts { width: 100px; }
}
/* 「操作」列 sticky 右：弹窗（Teleport 到 body、z-index:50）会盖住列表中段，
   把这一列钉在右侧，无论弹窗开多大都能看到「编辑/删除」，避免"用户会隐藏"。
   z-index 必须 > thead 的 2，否则被吸顶表头压住；背景用 --c-surface 与行底色一致。
   ⚠ `col.w-uacts` 只定宽度，不能加 position（col 不支持）。 */
tbody td.uacts, thead th.uacts { position: sticky; right: 0; z-index: 3; background: var(--c-surface); }

</style>
