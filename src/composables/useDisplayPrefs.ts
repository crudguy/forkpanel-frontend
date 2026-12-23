/**
 * 纯显示偏好的账号级同步（045）。
 *
 * 与 useTimePref（042）同一口径：**服务端 > 本机**。同一浏览器换个人登录时
 * 不能继承上一个人的主题 / 密度 / 折叠态——这正是 localStorage 方案的根本缺陷。
 *
 * 覆盖范围：density / hidden_cols / page_sizes / nav_collapsed（time_mode
 * 仍由 useTimePref 负责，todo_ignores 由 DashboardView 负责，二者各有独立语义）。
 *
 * ⚠ theme 已于 2026-12-23 从账号级同步摘出，改为浏览器级（见 theme.ts）：
 * 颜色模式跟设备/浏览器走、不跟用户走，登录页与登录后共用同一本机值，
 * 否则未认证态选的主题会被服务端旧值覆盖。后端 user_preferences.theme 列保留
 * 兼容，前端不再读写。
 *
 * 迁移规则：服务端某字段为 null = 该用户从未表态；此时仅当本机对该字段有**显式
 * 非默认**选择时回填一次，避免给全部用户写入一堆"等于默认"的无信息记录。
 * 各字段的"是否有显式值"由其所属模块回答（见各自的 stored* 导出）。
 *
 * PATCH 触发与各 setter 解耦：本模块不 import auth（会与 auth.ts→本模块形成循环），
 * 而是维护 enabled 标志，由 auth.ts 在 loadMe 成功后开启、logout 时关闭。未开启时
 * setter 只写本机，不产生无谓的 401 请求（登录页切主题就是这种场景）。
 */
import { api } from '@/api/client'
import { API } from '@/api/endpoints'
import type { TableDensity } from './useTablePrefs'
import { storedDensity, applyDensity, storedHiddenCols, applyHiddenCols } from './useTablePrefs'
import { storedPageSize, applyPageSize } from './useTableControls'
import { storedNavCollapsed, applyNavCollapsed } from './nav'
import { setDisplayPrefSink } from './displayPrefSink'

/** GET / PATCH 的完整偏好响应。字段可为 null = 该用户从未表态。 */
export interface UserPreferences {
  time_mode: 'local' | 'utc' | null
  /** 后端历史列（045），前端已不读写；保留字段只为不丢 GET 响应里的原值。 */
  theme?: string | null
  density: TableDensity | null
  hidden_cols: Record<string, string[]>
  page_sizes: Record<string, number | 'all'>
  nav_collapsed: boolean | null
  todo_ignores?: unknown[]
}

/** 是否已登录且偏好已加载完成；由 auth.ts 切换。未开启时所有写操作只落本机。 */
let enabled = false
export function setDisplayPrefsEnabled(v: boolean) {
  enabled = v
  // 各本机 setter 通过这个出口触发 PATCH；登出后清空，避免登录页切主题也发请求。
  // setter 是同步的，网络失败只能留 warn：本机值已经生效，不该打断用户操作。
  setDisplayPrefSink(v
    ? (patch) => { void pushDisplayPref(patch).catch((e) => console.warn('[panel] 显示偏好保存失败：', e)) }
    : null)
}

/** 最近一次从服务端拉到的快照，供测试 / 调试读取；不参与写入判断。 */
let loaded: UserPreferences | null = null

/** 写服务端。未登录 / 未加载时不发请求（本机 setter 已经生效，此处静默跳过）。 */
export async function pushDisplayPref(patch: Partial<UserPreferences>): Promise<void> {
  if (!enabled) return
  await api.patch<UserPreferences>(API.preferences.self(), patch)
}

/**
 * 登录 / 会话恢复后调用。**一次 GET** 拿回全部显示偏好，逐字段分发：
 * 服务端有值 → 用它写回本机各 setter；服务端 null 且本机显式选过 → 回填一次。
 * 失败向上抛，由 auth.ts 的 catch 降级为"沿用本机设置"并留 warn。
 */
export async function syncDisplayPrefsFromServer(): Promise<void> {
  const r = await api.get<UserPreferences>(API.preferences.self())
  loaded = r
  // 密度：服务端有值以它为准并写回本机；null 且有显式值则回填一次。
  // 服务端值一律走 apply*（只写本机、不 emit），否则同步本身会 PATCH 回去。
  // 主题已不在此列（浏览器级，见文件头说明）。
  if (r.density) applyDensity(r.density)
  else if (storedDensity()) await pushDisplayPref({ density: storedDensity()! })

  // 列显隐 / 每页条数：按表 key 分桶。服务端给了一张表的偏好就写回那张表；
  // 本机有但服务端还没有的表回填一次。
  for (const [key, hidden] of Object.entries(r.hidden_cols ?? {})) {
    applyHiddenCols(key, hidden)
  }
  const localHidden = storedHiddenCols()
  const backfillHidden: Record<string, string[]> = {}
  for (const [key, hidden] of Object.entries(localHidden)) {
    if (!(key in (r.hidden_cols ?? {})) && hidden.length) backfillHidden[key] = hidden
  }
  if (Object.keys(backfillHidden).length) await pushDisplayPref({ hidden_cols: backfillHidden })

  for (const [key, size] of Object.entries(r.page_sizes ?? {})) {
    applyPageSize(key, size)
  }
  const localSizes = storedPageSize()
  const backfillSizes: Record<string, number | 'all'> = {}
  for (const [key, size] of Object.entries(localSizes)) {
    // 100 是全站默认档：回填它只会在服务端留下一条无信息的记录（本机本来就是 100）
    if (size !== 100 && !(key in (r.page_sizes ?? {}))) backfillSizes[key] = size
  }
  if (Object.keys(backfillSizes).length) await pushDisplayPref({ page_sizes: backfillSizes })

  // 侧栏折叠：null = 从未表态，本机显式设置过（含 false，即明确展开）才回填。
  if (r.nav_collapsed != null) applyNavCollapsed(r.nav_collapsed)
  else if (storedNavCollapsed() != null) {
    await pushDisplayPref({ nav_collapsed: storedNavCollapsed()! })
  }
}

/** 供测试与调试读取最近一次加载的快照。 */
export function loadedDisplayPrefs(): UserPreferences | null {
  return loaded
}
