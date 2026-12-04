<script setup lang="ts">
/**
 * 软件与服务（列表页）。
 *
 * 交互设计：
 * - 本页只负责**软件**（白名单安装/卸载）与**服务列表**概览。
 *   单个服务的启停、日志、配置编辑已移到独立详情页 `/services/:unit`
 *   （ServiceDetailView）——原先它们挤在一个模态弹窗里，配置编辑器与日志区
 *   都只有半屏高；改成独立页后地址可分享、浏览器「返回」可用、编辑区有完整高度。
 * - 服务表格**行点击 → 跳转详情页**（不再是弹窗）。
 * - 软件区展示白名单内已装列表（/packages），卸载需输入包名确认；
 *   安装/卸载走任务队列，进度由 SSE（/api/v1/events/tasks）推送并在顶部任务条展示。
 */
import { ref, onMounted, onUnmounted, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, errorText, isUnsupported, ApiError } from '@/api/client'
import { API } from '@/api/endpoints'
import { toast } from '@/composables/useToast'
import SortTh from '@/components/SortTh.vue'
import TablePager from '@/components/TablePager.vue'
import { useTableControls } from '@/composables/useTableControls'
// ServiceConfig / ServiceJournal / fmtDateTime 随服务弹窗一并移出（现由详情页使用）
import { CAP, PackageInfo, PackageCatalogEntry, UpgradablePkg, ServiceInfo as Svc, ServiceRef, TaskRun, TASK_FINISHED, serviceStateLabel, serviceStateBadge, taskStateBadge, taskStateLabel } from '@/api/types'
import { useAuthStore } from '@/stores/auth'
import EmptyState from '@/components/EmptyState.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import InstallPackageDialog from '@/components/InstallPackageDialog.vue'
import PkgHelpDialog from '@/components/PkgHelpDialog.vue'
import HelpBtn from '@/components/HelpBtn.vue'
import HelpDrawer from '@/components/HelpDrawer.vue'
import Icon from '@/components/Icon.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import { usePolling } from '@/composables/usePolling'
// 软件区的卡片分组 / 单元兜底匹配 / 跨主版本文案：纯逻辑在 .ts 里（SFC 内测不了）
import { findServiceUnit, groupInstalled, groupInstallable, majorUpgradeDetail } from '@/composables/serviceCards'
import { matchFields } from '@/composables/listSearch'
import PkgIcon from '@/components/PkgIcon.vue'
import TabBar from '@/components/TabBar.vue'
import HintTip from '@/components/HintTip.vue'
import PageLayout from '@/components/PageLayout.vue'

// Svc 直接取 types.ts 的 ServiceInfo（与服务详情页共用，避免两处各自定义漂移）；
// 以别名引入是为保留本文件既有的 Svc 写法、压低改动面。
// pkg = 逻辑包名，用于"按包门控"：只有**同一个包**在跑时才禁它的按钮，
// 不同包可以并行提交（后端按 Package 组串行排队，第二个会停在"排队中"）。
interface TaskWatch { id: number; pkg: string; label: string; state: string; percent: number; out?: string[] }

const auth = useAuthStore()
const svcs = ref<Svc[]>([])
const loading = ref(true)        // 服务列表首次加载骨架
const pkgs = ref<PackageInfo[] | null>(null)
const error = ref('')
const pkgNote = ref('')
const helpOpen = ref(false)   // 「软件与服务说明」抽屉
// svcError 随服务弹窗移除（服务操作的错误提示现由详情页承载）
// 注：此前有个 busy ref 名曰「软件安装/卸载提交中」，但全文件从未给它赋过值——
// 于是 :disabled="!!busy" 恒为 false，刷新按钮的禁用保护从来没生效过（假保护）。
// 已删除；按钮改用真实的加载态（服务 Tab 看 loading，软件 Tab 看 pkgs === null）。
const loadingPkg = ref('')      // 正在提交安装的包名
// 正在切换 hold 的包名。与 loadingPkg 分开：装卸走任务队列（异步、有进度），
// hold 是秒级同步操作，两种忙态来源不同，混用一个 ref 会互相掩盖。
const holdingPkg = ref('')
// 安装对话框状态：点「+ 安装」先弹窗选版本，再提交。
// 演进：行内版本输入框（25 行重复占位）→ 区块头总开关（易看漏）→ 现在的安装弹窗
// （选择入口就在操作路径上，且版本是下拉选项而非手输，避免输错）。
const dlgPkg = ref('')            // 弹窗当前包名；空=未打开
const dlgVersions = ref<string[]>([])
// 已安装版本由**后端**给出（apt policy 的 Installed: 行），比前端拿已装列表反查
// 可靠——逻辑名与真实包名不一致时（php-fpm ↔ php8.4-fpm）前端反查会漏。
const dlgInstalled = ref<string | null>(null)
const dlgLoading = ref(false)
// 后端白名单随 /packages 下发的 name→label 映射（品牌名，如 apache2→Apache）。
// 单一事实源在后端，前端只消费，不在 CATEGORIES 里再维护一份标签。
const labelMap = ref<Map<string, string>>(new Map())
function labelOf(n: string): string { return labelMap.value.get(n) ?? n }

// 官方仓库通常不含、需先配第三方软件源才能安装的包（后端下发，前端只消费）。
// 这类包仍保留安装入口（配好源即可装），只是加提示避免用户白点一次才发现装不了。
const externalPkgs = ref<Set<string>>(new Set())
/**
 * 逻辑包名 → 说明条目（用途 / 主要功能 / 适用场景 / 使用方式），随 `/packages` 的
 * `catalog` 下发。软件卡片上的「说明」与下方「可安装」行共用这一份。
 *
 * 单一事实源在后端 `ALLOWED_PACKAGES`：前端若另写一张 22 条文案表，后端加包时
 * 这里不会报错，只会让某个软件「点开说明是空的」——所以文案一个字都不写死。
 */
const helpMap = ref<Map<string, PackageCatalogEntry>>(new Map())
/** 当前打开的说明弹窗对应的软件（空串=不显示）。存 name 而非条目本身，
 *  这样刷新列表后弹窗内容会跟着更新，不会停留在旧文案上。 */
const helpPkg = ref('')
const helpInfo = computed<PackageCatalogEntry | null>(
  () => helpMap.value.get(helpPkg.value) ?? null,
)
function openHelp(name: string) { helpPkg.value = name }
/**
 * 可升级清单（探测结果）。
 * 独立于 pkgs 软新鲜度单独存：它要对白名单跑一次 apt-cache policy（秒级子进程），
 * 判定取版本表最高版（跨源）而非 apt 的 Candidate，避免 pin 压低时漏报更新。
 * 失败时**不写 error**（否则常驻卡片抖动），空数组=无可升级项，属正常状态。
 */
const upgradable = ref<UpgradablePkg[]>([])
function needsExternalSource(n: string): boolean { return externalPkgs.value.has(n) }

// 注：此前这里另有一份 WHITELIST 数组，与 CATEGORIES 重复且与后端 ALLOWED_PACKAGES
// 三角漂移（改一处漏两处）。现在包集合的唯一事实源是下面的 CATEGORIES.pkgs，
// 与后端 ALLOWED_PACKAGES 的一致性由 ci/check-pkg-whitelist.sh 双向校验。
const canManage = computed(() => auth.enabled(CAP.SERVICE_MANAGE, 'service.manage'))
// 权限点必须是 package.manage（见后端 auth::perm::PACKAGE_MANAGE）——此前误传成
// 能力位名 package.install，而权限集合里根本没有这一项，导致 owner 也过不了
// `enabled = supported && can`，安装/卸载按钮被自己 disable（能力位 supported 是 true）。
const canPkg = computed(() => auth.enabled(CAP.PACKAGE_INSTALL, 'package.manage'))
// 升级与安装是两个能力位（package.upgrade / package.install），别混用：
// 探测「有新版」属只读，但仍要 package.manage 权限，故用 enabled 而非仅 supported。
const canUpgrade = computed(() => auth.enabled(CAP.PACKAGE_UPGRADE, 'package.manage'))
/** 逻辑包名 → 可升级到的版本（探测结果；空=无可升级项）。 */
const upgradableMap = computed(() => new Map(upgradable.value.map(u => [u.name, u])))
const installedNames = computed(() => new Set(pkgs.value?.map(p => p.name) ?? []))

// 「软件 / 服务」两个 Tab 由**子路由**驱动（services-software / services-units 指向本组件）：
// 顶栏标题随路由 meta.title 变化、Tab 可深链可前进后退，与「主机监控」同范式。
// 故 tab 只是路由的投影，不再持有本地状态——避免 URL 与界面各说各话。
const route = useRoute()
const tab = computed<'software' | 'services'>(() =>
  route.name === 'services-units' ? 'services' : 'software')

// 「?filter=failed」深链：概览磁贴报「N 个服务异常」时，点进来只列失败项。
// 客户端过滤而非给 API 传 filter —— svcs 同时供软件卡片反查服务状态，
// 裁掉会让「已安装软件」的服务状态误显示为无服务。
const onlyFailed = computed(() => route.query.filter === 'failed')
const shownSvcs = computed(() => onlyFailed.value
  ? svcs.value.filter(s => s.state === 'failed') : svcs.value)
// 页级搜索框位于 tools-row：两个 Tab 共用同一个查询词（同一时刻只渲染一个 Tab）。
// 只过滤 shownSvcs 的**副本**——svcs 原样保留给软件卡片反查服务状态，裁掉会误显示无服务。
// 关键字段取用户在表里看得见的：服务名 / 说明 / 状态文案（搜「失败」能直接命中心态）。
const q = ref('')
const searchedSvcs = computed(() => shownSvcs.value.filter(s =>
  matchFields(q.value, [s.name, s.description, serviceStateLabel(s.state)])))
// 列头排序：与「仅看失败」筛选**正交**——searchedSvcs 是筛选结果，svcRows 再在筛选结果上排序。
// 数据源是前端内存（svcs 随 5s 轮询刷新），排序不改后端请求，仅影响展示顺序。
// 排序规则抽成纯函数 composables/svcTableSort.ts（有单测）；视图只管「点表头切列/方向」。
import { sortSvcRows, type SvcSortKey, type SvcSortDir } from '@/composables/svcTableSort'
const sortKey = ref<SvcSortKey>('name')
const sortDir = ref<SvcSortDir>('asc')
/** 在当前筛选结果上应用排序；排序只影响展示，不改原始数据与筛选语义。 */
const svcRows = computed(() => sortSvcRows(searchedSvcs.value, sortKey.value, sortDir.value))
function toggleSvcSort(k: SvcSortKey) {
  if (sortKey.value === k) {
    sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc'
  } else {
    sortKey.value = k
    // 各列首点默认升序（名字 A→Z、状态从健康到异常、自启 是→否、说明 A→Z），再点切反。
    sortDir.value = 'asc'
  }
}
// ── 分页（项目规范：共享 useTableControls，仅用它切片；排序仍走上面的 sortSvcRows）──
// 服务数通常不大，默认每页 100 足够一屏看完，超过才出现分页脚与每页条数选择。
const { size, page, pageCount, pageRows, total, changeSize, gotoPage } = useTableControls({
  rows: svcRows, defaultSize: 100, columns: [], persistKey: 'services.units',
})
/** 改搜索词回第一页：否则「搜到 3 条却停在第 4 页」会先空一屏再被夹回来 */
watch(q, () => { page.value = 1 })

// 供全站统一的分段控件 components/TabBar.vue 渲染（路由模式：点击即导航，
// 高亮按 route.path 精确比对）。顺序与侧边栏菜单名「软件与服务」对齐：
// 软件在前（默认 Tab）、服务在后。
const TABS = [
  { to: '/services/software', label: '软件' },
  { to: '/services/units', label: '服务' },
]

// 软件包按运维职责分组，顺序即展示顺序。
//
// 这里是**前端可安装/可卸载包集合的唯一事实源**（pkgs 的并集），不再另设 WHITELIST。
// 收窄说明：已去掉 curl/wget/git/unzip/tar 这类通用基础工具——它们与"服务管理"
// 无关，混进已安装清单只会制造噪声（面板以 root 运行，白名单本就该尽量小）。
// 与后端 ALLOWED_PACKAGES 的一致性由 ci/check-pkg-whitelist.sh 双向校验：
// 后端新增而前端没加 → 用户拿不到安装入口；前端新增而后端没加 → 点了被 400 拒绝。
//
// ⚠ 别把 CATEGORIES 搬进 composables/：那个脚本硬编码了提取路径
// (FE_SRC=…/src/views/ServicesView.vue) 并正则抽 pkgs: [...] 数组，搬走后它
// 本地硬失败、CI 下静默跳过 —— 两端都是门禁失效，而失效的样子是「全绿」。
const CATEGORIES: { key: string; label: string; pkgs: string[] }[] = [
  { key: 'web', label: 'Web 服务', pkgs: ['nginx', 'caddy', 'apache2', 'haproxy'] },
  { key: 'db', label: '数据库', pkgs: ['mariadb-server', 'postgresql'] },
  { key: 'cache', label: '缓存', pkgs: ['redis', 'memcached', 'valkey-server'] },
  // 运行时 = 程序跑起来必须在场的；编译工具 = 构建期用，服务器跑已编译好的程序不需要（勿再合回一类）
  { key: 'runtime', label: '运行时', pkgs: ['php-fpm', 'nodejs'] },
  { key: 'devtools', label: '编译开发工具', pkgs: ['default-jdk', 'golang-go', 'cargo'] },
  { key: 'storage', label: '存储', pkgs: ['minio'] },
  { key: 'monitor', label: '监控', pkgs: ['prometheus', 'grafana', 'netdata'] },
  { key: 'sec', label: '安全', pkgs: ['certbot', 'fail2ban', 'ufw'] },
  { key: 'network', label: '网络', pkgs: ['wireguard-tools'] },
]

// 软件（包）→ 服务（systemd 单元）的候选名表（UNIT_HINTS）与匹配函数已从本文件抽走，
// 见 composables/serviceCards.ts —— SFC 里的函数 vitest 收不到，抽出去才有测试钉住。

// 已安装软件按类别分组：只保留确有包在 pkgs 里的类别（空类别不渲染小标题）。
const installedByCat = computed(() =>
  // 类别顺序与组内顺序都由 CATEGORIES 决定（卡片位置稳定，不随接口返回顺序跳位）；
  // 后端下发的实测 unit 优先，查不到才用服务列表兜底。
  groupInstalled(CATEGORIES, pkgs.value ?? [], n => findServiceUnit(n, svcs.value)))

// 可安装软件按类别分组：白名单内、且尚未安装的包。
const installableByCat = computed(() => groupInstallable(CATEGORIES, installedNames.value))

/**
 * 软件 Tab 共用同一个 q：按包名 / 品牌名 / 后端下发的用途说明匹配。
 * 过滤发生在分组**之后**——CATEGORIES 的类别顺序与组内顺序不变，pkgs 原集合也不动；
 * 空类别连同标题一起去掉（与 groupInstalled/groupInstallable 的既有约定一致）。
 */
const visibleInstalledByCat = computed(() => {
  if (!q.value.trim()) return installedByCat.value
  return installedByCat.value
    .map(c => ({
      ...c,
      items: c.items.filter(p => matchFields(q.value, [
        p.name, labelOf(p.name), helpMap.value.get(p.name)?.summary,
      ])),
    }))
    .filter(c => c.items.length > 0)
})
const visibleInstallableByCat = computed(() => {
  if (!q.value.trim()) return installableByCat.value
  return installableByCat.value
    .map(c => ({
      ...c,
      items: c.items.filter(n => matchFields(q.value, [
        n, labelOf(n), helpMap.value.get(n)?.summary,
      ])),
    }))
    .filter(c => c.items.length > 0)
})
/** 零结果必须是独立空态：不能落进「暂无已安装软件」，那会把「没搜到」说成「没装」。 */
const pkgNoMatch = computed(() => !!q.value.trim() && pkgs.value !== null
  && !visibleInstalledByCat.value.length && !visibleInstallableByCat.value.length)

async function load(silent = false) {
  // silent=true 是轮询刷新：不能重置 loading（否则表格每轮闪一次骨架），
  // 也不清 error（否则常驻表格抖动）；失败不写 error——下一轮成功即自愈。
  if (!silent) { error.value = ''; loading.value = true }
  // 请求级门控：init 系统未知时后端返 501（service.manage=no）
  if (!auth.supported(CAP.SERVICE_MANAGE)) { if (!silent) loading.value = false; return }
  try {
    const r = await api.get<{ services: Svc[] }>(API.services.list())
    // 兜底：services 缺失时保持空数组，后续 computed（filter/sort）不会崩
    svcs.value = r.services ?? []
  } catch (e) {
    if (!silent) error.value = errorText(e)
  }
  finally { if (!silent) loading.value = false }
}

// 包探测的真实成本：后端对白名单内每个候选都跑一次包管理器查询
// （Debian 上是 15 次 dpkg-query），不是一次廉价请求。Tab 来回切换若每次都全量探测，
// 很快就变成"切一下卡一下"。故给清单加软新鲜度：5s 内视为新鲜，除非显式 force。
let pkgLoadedAt = 0
async function loadPackages(force = false) {
  if (!force && pkgs.value && Date.now() - pkgLoadedAt < 5000) return
  pkgNote.value = ''
  // 同上：无包管理器时 package.install=no，枚举端点会 501
  if (!auth.supported(CAP.PACKAGE_INSTALL)) { pkgs.value = []; return }
  try {
    const r = await api.get<{ packages: PackageInfo[]; catalog: PackageCatalogEntry[] }>(API.packages.list())
    pkgs.value = r.packages ?? []
    labelMap.value = new Map((r.catalog ?? []).map(c => [c.name, c.label]))
    externalPkgs.value = new Set((r.catalog ?? []).filter(c => c.external).map(c => c.name))
    // 说明表：软件卡片上「说明」按钮的数据源（文案全部来自后端，前端不写死任何一条）
    helpMap.value = new Map((r.catalog ?? []).map(c => [c.name, c]))
    pkgLoadedAt = Date.now()
  } catch (e) {
    pkgs.value = []
    if (isUnsupported(e)) pkgNote.value = '软件包枚举功能即将推出（可先使用下方安装）'
    else pkgNote.value = errorText(e)
  }
}

/** 探测「有新版」。静默失败：探测是锦上添花，不该让整页报错或抖动。 */
async function loadUpgradable() {
  // 能力门控必须在请求前：无包管理器时端点会 501
  if (!auth.supported(CAP.PACKAGE_UPGRADE)) { upgradable.value = []; return }
  try {
    const r = await api.get<{ items: UpgradablePkg[] }>(API.packages.upgradable())
    upgradable.value = r.items ?? []
  } catch {
    upgradable.value = []   // 失败即"无可升级"，不写 error
  }
}

/** 升级到指定版本（v 为空=升到源里最新版）。
 *  confirmed=true 表示用户已在跨主版本警告弹窗里确认，后端据此放行；
 *  否则跨主版本升级会被后端 409 强制二次确认（不能只靠前端拦截）。 */
async function doUpgrade(n: string, v: string | undefined, confirmed = false) {
  error.value = ''
  loadingPkg.value = n
  try {
    const r = await api.post<{ task_id: number; created: boolean }>(
      API.packages.upgrade(), { name: n, version: v, confirm_major: confirmed || undefined })
    if (!r.created) error.value = '该升级任务已在进行中（已复用已有任务）'
    watchTask(r.task_id, n, `升级 ${labelOf(n)}${v ? ' 到 ' + v : '到最新版'}`)
  } catch (e) {
    // 跨主版本升级：后端返回 409（code 10005, detail.kind=major_upgrade）强制二次确认，
    // 这里拦截并弹出迁移警告，不落到通用错误文案里。
    if (e instanceof ApiError && e.code === 10005) {
      const d = e.detail as { kind?: string; from?: string; to?: string; note?: string } | undefined
      if (d?.kind === 'major_upgrade') {
        majorUpgrade.value = { name: n, version: v, from: d.from ?? '', to: d.to ?? '', note: d.note ?? '' }
        return
      }
    }
    if (isUnsupported(e)) error.value = '软件升级功能即将推出'
    else error.value = errorText(e)
  } finally { loadingPkg.value = '' }
}

// 跨主版本升级确认弹窗状态。后端对跨主版本（如 PostgreSQL 17→18、Node.js 20→24）
// 强制二次确认；这里只在用户真的点了「更新」且后端回了 409 时弹出，而非每次渲染都拦。
// mode 区分触发来源：install 弹窗也能触发升级（已装包选新版本），确认后须回 install 端点重发。
// 省略 mode 视为 upgrade（升级按钮那条路径）。
const majorUpgrade = ref<{ name: string; version?: string; from: string; to: string; note: string; mode?: 'install' | 'upgrade' } | null>(null)
const majorDetail = computed(() => {
  const m = majorUpgrade.value
  if (!m) return ''
  return majorUpgradeDetail({ label: labelOf(m.name), from: m.from, to: m.to, note: m.note })
})
async function confirmMajorUpgrade() {
  const m = majorUpgrade.value
  if (!m) return
  majorUpgrade.value = null
  if (m.mode === 'install') await doInstall(m.version, true)
  else await doUpgrade(m.name, m.version, true)
}

// ─────────────── 自动刷新 ───────────────
// 服务的启停 / 开机自启状态会变（在详情页操作、或系统层面变化），手动刷新不及时；
// 加轮询让列表常驻最新。5s 比进程页 3s 更克制——服务状态变化频率低，无需高刷。
// 仍配 visibilitychange 暂停 + onUnmounted 清理，避免后台标签页空转拉请求。
// 轮询只服务列表（软件区靠 SSE 任务流/手动刷新）；仅 services Tab 且有能力位时跑。
// 「当前 Tab / 能力位」用 enabled 表达：切到软件 Tab 时 tick 自动跳过，不需要
// 手写 start/stop；隐藏暂停 / 回可见补拉 / 卸载清理交给 usePolling。
usePolling({
  fn: () => load(true),
  ms: 5000,
  enabled: () => tab.value === 'services' && auth.supported(CAP.SERVICE_MANAGE),
})

/** Tab 切换由**路由变化**驱动（不再是点击 handler）：服务 → 立即拉一次并开轮询；
    软件 → 停轮询并加载软件清单。 */
watch(tab, (t) => {
  if (t === 'services') { load() }
  // 软件卡片的「服务状态」取自服务列表，而轮询只在服务 Tab 跑；切过来时补一次
  // silent 刷新，避免停在几分钟前的旧状态上。
  else { load(true); loadPackages(); loadUpgradable() }
})

/** 刷新当前 Tab：服务列表 reload，软件清单 reload（用户显式点刷新 → 强制，绕过新鲜度）。 */
function refresh() { if (tab.value === 'services') load() ; else { loadPackages(true); loadUpgradable() } }

onMounted(() => {
  // 两个子数据都预加载：软件区是默认 Tab；服务列表虽非默认，预拉一次让切到
  // 服务 Tab 时直接有数据、不用等骨架。
  // 轮询仍由 start() 按当前 tab 决定（默认 software → 不起轮询）。
  load()
  loadPackages()
  loadUpgradable()   // 首屏就要显示「有新版」徽标，缺了它用户得切Tab 才看到
})
onUnmounted(stopWatch)

// ─────────────── 安装/卸载任务进度 ───────────────

// 进度改走 SSE（/api/v1/events/tasks，后端 sse.rs::task_stream 广播
// progress / log / finished 三类事件），不再每 1.5s 轮询 /tasks：
// 装包是分钟级任务，轮询会产生大量无谓请求，且百分比更新有 1.5s 滞后。
//
// 终态判定沿用共享词表：此前写死 ['done',...]，而后端成功终态是 'ok'
// （'done' 根本不会出现）→ 任务完成后进度条永不停止。
const FINISHED = TASK_FINISHED
// 多任务并行：同一时刻可能有多条包任务在跑（后端按 Package 组串行排队，
// 没抢到闸门的停在 queued）。故这里是**集合**而不是单个 ref——
// 此前是单值 + "任意任务在跑就禁用全部按钮"，等于把并发能力整个废掉了。
const tasks = ref<TaskWatch[]>([])
// 已处理过终态的任务 id：SSE 的 finished 与连上后的补同步都会命中终态，
// 用集合去重，避免同一任务被刷两次。
const settled = new Set<number>()
const MAX_ES_RETRIES = 5
let es: EventSource | null = null
let esRetries = 0

function findTask(id: number) { return tasks.value.find(t => t.id === id) }

/** 该逻辑包是否有进行中的任务（排队中/进行中）——只禁**同一个包**的重复提交。 */
function pkgBusy(name: string) {
  return tasks.value.some(t => t.pkg === name && !FINISHED.has(t.state))
}

/** 切换升级钉住（apt-mark hold/unhold）。
 *
 *  同步操作（秒级），刻意不走任务队列——装卸/升级是耗时的外部命令，
 *  hold 只是改一个 apt 标记，套任务流反而让用户等一个不需要的进度条。
 *
 *  成功后**只改本地该项的 held**，不重拉列表：loadPackages 有 5s 软新鲜度，
 *  重拉会直接吃缓存、看不到刚发生的变化（软缓存吞掉即时反馈的坑）；
 *  下次自然刷新（或切 Tab 超过 5s）会与后端重新对齐。
 *
 *  成功提示走全局浮层 toast；失败落页面级 error（与 doUpgrade 同口径）。 */
async function doHold(n: string, held: boolean) {
  error.value = ''
  holdingPkg.value = n
  try {
    const r = await api.post<{ name: string; held: boolean }>(API.packages.hold(n), { held })
    const p = pkgs.value?.find(x => x.name === n)
    if (p) p.held = r.held
    toast(`${labelOf(n)} 已${r.held ? '钉住：不会被自动升级（手动指定版本仍可安装）' : '取消钉住：恢复自动升级'}`)
  } catch (e) {
    if (isUnsupported(e)) error.value = '当前包管理器不支持钉住（仅 apt 系提供该能力）'
    else error.value = errorText(e)
  } finally { holdingPkg.value = '' }
}

function watchTask(id: number, pkg: string, label: string) {
  // 幂等：后端把重复提交合并到同一 task_id，前端不能再插一条重复行
  if (!findTask(id)) {
    tasks.value = [...tasks.value, { id, pkg, label, state: 'queued', percent: 0, out: [] }]
  }
  openTaskStream()
  // 见 syncTaskOnce 注释：补一次状态同步，兜住"订阅前就已结束"的时间差
  void syncTaskOnce(id)
}
function stopWatch() { if (es) { es.close(); es = null } }
function dismissTask(id: number) {
  tasks.value = tasks.value.filter(t => t.id !== id)
  if (!tasks.value.length) stopWatch()
}

function openTaskStream() {
  // 流是全局的（/events/tasks 广播所有任务），已连上就复用，绝不重开
  if (es) { esRetries = 0; return }
  esRetries = 0
  es = new EventSource(API.events.tasks())
  es.onopen = () => { esRetries = 0 }
  // 事件里带 id：按 id 落到对应任务行；不属于本页已知任务的事件直接忽略
  // 收到 progress / log 就说明任务**真的开始跑了**（后端是拿到闸门之后才上报的）。
  // 状态必须一并纠正：前端只在建行时写 'queued'，此后仅 finished 与补同步会更新，
  // 会漏掉 queued → running 这一跃迁，显示出「排队中 5%」这种自相矛盾的组合。
  es.addEventListener('progress', (ev: MessageEvent) => {
    const d = parseEv<{ id: number; percent: number }>(ev)
    if (!d) return
    const t = findTask(d.id)
    if (!t) return
    t.percent = d.percent ?? 0
    if (t.state === 'queued') t.state = 'running'
  })
  es.addEventListener('log', (ev: MessageEvent) => {
    const d = parseEv<{ id: number; line: string }>(ev)
    if (!d) return
    const t = findTask(d.id)
    if (!t) return
    if (t.state === 'queued') t.state = 'running'
    const out = t.out ?? []
    out.push(d.line)
    t.out = out.slice(-10)   // 只留尾部：apt 输出很长，别把内存撑爆
  })
  es.addEventListener('finished', (ev: MessageEvent) => {
    const d = parseEv<{ id: number; state: string }>(ev)
    if (!d) return
    const t = findTask(d.id)
    if (!t) return
    t.state = d.state
    void onTaskFinished(d.id, d.state)
  })
  // EventSource 断线会自动重连，但要给失败反馈与重连上限（同 LogsView 审计 P7）：
  // 此前无上限，断网/后端重启时 UI 会长期停在「执行中」而没有任何提示
  es.onerror = () => {
    esRetries += 1
    if (esRetries > MAX_ES_RETRIES) {
      stopWatch()
      // 不清空列表（清空等于把用户正在看的任务弄丢）：尽力用 HTTP 补一次真实状态
      const pending = tasks.value.filter(t => !FINISHED.has(t.state))
      for (const t of pending) void syncTaskOnce(t.id)
      const who = pending.map(t => t.label).join('、')
      error.value = `任务进度实时推送已断开（连续 ${MAX_ES_RETRIES} 次重连失败）：${who || '进行中的任务'} 可能仍在执行，可到任务中心查看`
    }
  }
}

/** 单帧解析：坏帧直接丢弃，不阻断后续事件 */
function parseEv<T>(ev: MessageEvent): T | null {
  try { return JSON.parse(ev.data) as T } catch { return null }
}

/** 入队 → 订阅之间存在时间差，极短的任务可能在连上 SSE 前就已结束；
    连上后补一次状态同步，避免进度条永远停在「执行中」。
    也要把 queued 同步过来：包任务是串行排队的，后提交的那条会先停在 queued。 */
async function syncTaskOnce(id: number) {
  if (!findTask(id)) return
  try {
    const r = await api.get<TaskRun[] | { tasks: TaskRun[] }>(API.tasks.list())
    const list = Array.isArray(r) ? r : (r.tasks ?? [])
    const row = list.find(x => x.id === id)
    if (!row) return
    const cur = findTask(id)
    if (!cur) return
    if (row.progress != null) cur.percent = row.progress
    // 状态一律同步（含 queued）——此前只在终态时写，排队中的任务会一直显示"进行中"
    if (typeof row.state === 'string') cur.state = row.state
    if (FINISHED.has(row.state)) await onTaskFinished(id, row.state)
  } catch { /* 同步失败不致命：SSE 仍在工作 */ }
}

async function onTaskFinished(id: number, state: string) {
  if (settled.has(id)) return     // SSE 的 finished 与补同步可能同时命中终态
  settled.add(id)
  // log 事件已实时累积输出；若该任务没有产生日志事件，回落到 HTTP 读取
  const t = findTask(id)
  if (t && !t.out?.length) {
    try {
      const o = await api.get<{ lines?: string[] }>(API.tasks.output(id) + '?lines=12')
      const cur = findTask(id)
      if (cur) cur.out = (o.lines ?? []).slice(-10)
    } catch { /* 输出读取失败不阻断状态展示 */ }
  }
  // 成功终态是 'ok'（不是 'done'，后端从不返回 done）——
  // 此处若写 'done' 则刷新分支永不命中，装完软件列表不更新
  // 升级成功也要刷新可升级清单，否则「有新版」徽标会一直挂着（版本已变但徽标没消）
  if (state === 'ok') { loadPackages(true); loadUpgradable(); load() }
  // 全部任务都落终态才断流：多任务并行时不能有一条完成就关掉 SSE
  if (tasks.value.every(x => FINISHED.has(x.state))) stopWatch()
}

// 徽标与文案统一走共享词表（src/api/types.ts），与任务中心口径一致
function taskBadge(s: string) { return taskStateBadge(s) }
function taskStateText(s: string) { return taskStateLabel(s) }

// ─────────────── 软件安装 / 卸载 ───────────────

// 点「+ 安装」：先开弹窗并按需拉该包的可用版本（不阻塞——查不到列表也能交后端按源默认装）。
// 版本查询失败不当错误：那只会让用户没法选具体版本，但按源当前版本安装仍然可用。
async function askInstall(p: string) {
  error.value = ''
  dlgPkg.value = p
  dlgVersions.value = []
  dlgInstalled.value = null
  dlgLoading.value = true
  try {
    const r = await api.get<{ name: string; versions: string[]; installed: string | null }>(API.packages.versions(p))
    dlgVersions.value = r.versions ?? []
    dlgInstalled.value = r.installed ?? null
  } catch {
    dlgVersions.value = []   // 查不到列表：弹窗无版本可选，确认时交后端按源默认装
  } finally { dlgLoading.value = false }
}

function closeInstallDlg() { dlgPkg.value = ''; dlgVersions.value = []; dlgInstalled.value = null; dlgLoading.value = false }

// 弹窗确认后真正提交（version 为 undefined 表示未选具体版本，交后端按源当前版本装）。
// 已装包选到跨主版本时，后端同样会 409 强制二次确认（install 语义上等于升级），
// 此处须与 doUpgrade 一致地拦截弹窗，否则会落到通用错误文案、装不成。
async function doInstall(v: string | undefined, confirmed = false) {
  const p = dlgPkg.value
  if (!p) return
  closeInstallDlg()
  loadingPkg.value = p; error.value = ''
  try {
    const r = await api.post<{ task_id: number; created: boolean }>(
      API.packages.install(), { name: p, version: v, confirm_major: confirmed || undefined })
    if (!r.created) error.value = '该安装任务已在进行中（已复用已有任务）'
    watchTask(r.task_id, p, `安装 ${p}${v ? ' @ ' + v : ''}`)
  } catch (e) {
    if (e instanceof ApiError && e.code === 10005) {
      const d = e.detail as { kind?: string; from?: string; to?: string; note?: string } | undefined
      if (d?.kind === 'major_upgrade') {
        majorUpgrade.value = { name: p, version: v, from: d.from ?? '', to: d.to ?? '', note: d.note ?? '', mode: 'install' }
        return
      }
    }
    if (isUnsupported(e)) error.value = '软件安装功能即将推出'
    else error.value = errorText(e)
  } finally { loadingPkg.value = '' }
}

async function removePkg(n: string) {
  error.value = ''
  try {
    const r = await api.del<{ task_id: number; created: boolean }>(API.packages.remove(n))
    if (!r.created) error.value = '该卸载任务已在进行中（已复用已有任务）'
    watchTask(r.task_id, n, `卸载 ${n}`)
  } catch (e) { error.value = errorText(e) }
}

// ─────────────── 跳转服务详情 ───────────────
// 服务的启停 / 日志 / 配置编辑都在独立详情页（/services/:unit）；本页只做入口。
// 原先这三块挤在模态弹窗里，配置编辑器与日志区都只有半屏高，且地址不可分享。
const router = useRouter()
/** 退出「仅看失败」筛选，回到完整服务列表。 */
function clearFilter() { router.replace({ name: 'services-units' }) }
function goDetail(s: Svc) {
  router.push({ name: 'service-detail', params: { unit: s.name } })
}
/** 软件卡片 → 对应服务的详情页（与点服务行走的是同一个入口）。 */
function goUnit(s: ServiceRef) { router.push({ name: 'service-detail', params: { unit: s.name } }) }

// 状态徽标统一走共享 serviceStateBadge（src/api/types.ts），与任务中心口径一致

// ─────────────── 卸载软件确认（需输入包名） ───────────────

const confirmRemove = ref<string | null>(null)
const confirmTitle = computed(() => confirmRemove.value ? `卸载软件 ${labelOf(confirmRemove.value)}` : '')
// 文案不提「任务队列 / 包管理器 remove」等实现细节，只说用户关心的后果：
// 配置文件与数据一般保留、请确认无业务依赖。
const confirmDetail = computed(() => confirmRemove.value
  ? `将从系统中卸载 ${labelOf(confirmRemove.value)}。配置文件与用户数据一般会保留，请确认没有正在运行的业务依赖它。`
  : '')
const confirmWord = computed(() => confirmRemove.value ?? undefined)

function askRemove(n: string) { confirmRemove.value = n }

async function doConfirmed() {
  const n = confirmRemove.value
  confirmRemove.value = null
  if (n) await removePkg(n)
}
</script>

<template>
  <PageLayout>
    <!-- 头部单行：Tab 用全站统一的分段控件（components/TabBar.vue）。 -->
    <div class="tools-row">
      <TabBar :tabs="TABS" />
      <span class="spacer" />
      <!-- 搜索放页级工具条：两个 Tab 共用同一入口，位置沿用全站「spacer 右侧动作簇」范式 -->
      <input v-model="q" class="filter" type="search" autocomplete="off"
        :placeholder="tab === 'services' ? '搜索服务名 / 说明 / 状态…' : '搜索软件名称 / 用途…'"
        :aria-label="tab === 'services' ? '搜索服务' : '搜索软件'" />
      <button v-if="q" class="btn-ghost btn-sm" type="button" title="清空搜索" @click="q = ''">清空</button>
      <HelpBtn title="软件与服务说明" aria-label="软件与服务说明" :expanded="helpOpen" @click="helpOpen = true" />
      <!-- 禁用依据必须是真实加载态：此前用恒空的 busy，保护从未生效 -->
      <RefreshBtn :disabled="tab === 'services' ? loading : pkgs === null" @click="refresh()" />
    </div>

    <p v-if="error" class="err" role="alert">{{ error }}<button class="btn-ghost btn-sm err-retry" type="button" @click="load()">重试</button></p>

    <!-- 安装/卸载/升级任务进度：多任务并行，逐条展示。
         后提交的包任务会先停在「排队中」——后端按 Package 组串行，
         等前一条释放 apt/dpkg 全局锁后自动开始（不是失败）。 -->
    <div v-if="tasks.length" class="card taskstrip">
      <div v-for="t in tasks" :key="t.id" class="ts-row">
        <div class="ts-head">
          <Icon name="terminal" :size="15" />
          <strong>{{ t.label }}</strong>
          <span class="badge" :class="taskBadge(t.state)"
                :title="t.state === 'queued' ? '等待前一个软件操作释放 apt/dpkg 锁，会自动开始' : undefined">
            {{ taskStateText(t.state) }} {{ t.percent }}%
          </span>
          <span class="spacer" />
          <button class="btn-ghost btn-sm" @click="dismissTask(t.id)">关闭</button>
        </div>
        <div class="progress"><i :style="{ width: t.percent + '%' }" /></div>
        <pre v-if="t.out?.length" class="out">{{ t.out.join('\n') }}</pre>
      </div>
    </div>

    <!-- 服务 Tab：常驻轮询的列表 -->
    <div v-if="tab === 'services'">
      <EmptyState v-if="!auth.supported(CAP.SERVICE_MANAGE)"
        title="当前环境不支持服务管理"
        :reason="auth.capabilities[CAP.SERVICE_MANAGE]?.reason ?? undefined" />
      <div v-else class="card flush svc-card">
        <!-- 从概览「N 个服务异常」磁贴深链进来时生效：只列失败项，一键回到全部 -->
        <p v-if="onlyFailed && !loading" class="filter-tip">
          仅显示失败的服务（{{ shownSvcs.length }}）
          <button class="btn-ghost btn-sm" type="button" @click="clearFilter">显示全部</button>
        </p>
        <!-- 首次加载骨架；轮询(silent)不触发，表格不闪骨架 -->
        <div v-if="loading && !svcs.length" class="skeleton shimmer box" />
        <template v-else>
          <div class="t-scroll">
          <table v-table-nav>
            <colgroup>
              <col class="w-name" /><col class="w-state" /><col class="w-enabled" /><col /><col class="w-acts" />
            </colgroup>
            <thead><tr>
              <SortTh label="服务" :active="sortKey === 'name'" :dir="sortDir" @sort="toggleSvcSort('name')" />
              <SortTh label="状态" :active="sortKey === 'state'" :dir="sortDir" @sort="toggleSvcSort('state')" />
              <SortTh class="num" label="开机自启" :active="sortKey === 'enabled'" :dir="sortDir" @sort="toggleSvcSort('enabled')" />
              <SortTh label="说明" :active="sortKey === 'desc'" :dir="sortDir" @sort="toggleSvcSort('desc')" />
              <th class="acts-col">操作</th>
            </tr></thead>
            <tbody>
              <tr v-for="s in pageRows" :key="s.name" class="rowlink" @click="goDetail(s)">
                <td class="svc-name" :title="s.name">
                  {{ s.name }}
                  <span v-if="!s.managed" class="badge"
                    title="该服务非面板创建（不代表故障）：启停操作仍可用，停止前需二次确认">未托管</span>
                </td>
                <td><span class="badge" :class="serviceStateBadge(s.state)">{{ serviceStateLabel(s.state) }}</span></td>
                <td class="num">{{ s.enabled ? '是' : '否' }}</td>
                <td class="dim svc-desc" :title="s.description ?? '—'">{{ s.description ?? '—' }}</td>
                <td class="acts-col nowrap"><button class="btn-ghost btn-sm">详情 ›</button></td>
              </tr>
              <tr v-if="!pageRows.length"><td colspan="5">
                <EmptyState
                  :title="q.trim() ? `没有匹配「${q.trim()}」的服务` : (onlyFailed ? '没有失败的服务' : '未发现服务')"
                  :hint="q.trim() ? '换个关键词，或清空搜索查看全部服务。'
                    : (onlyFailed ? '异常已恢复，或该筛选下暂无失败单元' : undefined)">
                  <template v-if="q.trim()" #cta>
                    <button class="btn-ghost" type="button" @click="q = ''">清空搜索</button>
                  </template>
                </EmptyState>
              </td></tr>
            </tbody>
          </table>
          <!-- 分页脚：可见性由组件自判（total 超过最小档 10 条才出现），这里不再写 v-if -->
          <TablePager
            :total="total" :page="page" :size="size" :page-count="pageCount"
            @update:page="gotoPage" @update:size="changeSize" />
        </div>
        </template>
      </div>
    </div>

    <!-- 软件 Tab：按运维类别分组（Web/数据库/缓存/运行时/编译开发工具/安全），靠任务流/手动刷新 -->
    <div v-else>
      <EmptyState v-if="!auth.supported(CAP.PACKAGE_INSTALL)"
        title="当前环境不支持软件包管理"
        :reason="auth.capabilities[CAP.PACKAGE_INSTALL]?.reason ?? undefined" />
      <template v-else>
        <div v-if="pkgs === null" class="card"><div class="skeleton shimmer box" /></div>
        <!-- 搜索零结果是独立状态：不能落进下面的「暂无已安装软件」，那会把「没搜到」说成「没装」 -->
        <EmptyState v-else-if="pkgNoMatch" :title="`没有匹配「${q.trim()}」的软件`"
          hint="换个关键词，或清空搜索查看全部软件。">
          <template #cta>
            <button class="btn-ghost" type="button" @click="q = ''">清空搜索</button>
          </template>
        </EmptyState>
        <template v-else>
          <p v-if="pkgNote" class="tip dim">{{ pkgNote }}</p>
          <!-- 已安装软件：按类别分组 -->
          <div v-if="visibleInstalledByCat.length" class="card" style="margin-bottom:14px">
            <!-- 不再挂「（白名单内 N 个）」：
                 ① "白名单内"是实现概念，用户不关心这个限制条件；
                 ② 总数已被下面每个类别标题的「已装 1/3 」分项表达，更直观且带分母。 -->
            <div class="sec-head">
              <Icon name="database" :size="16" /> 已安装软件
              <!-- 文案刻意不提「白名单 / root / 任意代码执行」：那是实现侧的安全理由，
                   用户只需知道"这里提供的是经过验证的常用软件"。
                   说明段落收进标题旁的气泡（悬停展开），此处不再常驻占版面。 -->
              <HintTip wide label="已安装软件说明"
                text="这里只提供经过验证的常用运维软件。卸载会排队执行，进度见顶部任务条。" />
            </div>
            <template v-for="cat in visibleInstalledByCat" :key="cat.key">
              <div class="cat-head">
                {{ cat.label }}
                <span class="cat-count">已装 {{ cat.items.length }}/{{ cat.pkgs.length }}</span>
              </div>
              <div class="pkg-grid">
                <div v-for="p in cat.items" :key="p.name" class="pkg">
                  <!-- 两行布局：单行放不下"包名 + 长版本号 + 管理器 + 状态 + 两个操作"，
                       而 .pkg-name 是唯一可收缩项，空间不足时被压到 0 → 名称整个消失。
                       故第一行只放包名（独占，ellipsis + title 悬停看全名）与右侧操作图标。 -->
                  <div class="pkg-head">
                    <!-- 软件图标：官方 logo(B) 优先，无 logo 时回退首字母徽章(A)。
                         flex:none —— 图标绝不能参与收缩，空间不足时被压扁的是包名。 -->
                    <PkgIcon :name="p.name" :label="labelOf(p.name)" :size="18" />
                    <span class="pkg-name mono" :title="p.name">{{ labelOf(p.name) }}</span>
                    <span class="pkg-actions">
                      <!-- 说明放在操作簇**最左**：它只读、无副作用，是"了解这个软件"的起点，
                           与右侧增删改类的操作在语义上分开。无文案时不渲染（后端未下发时
                           宁可没有按钮，也不给一个点开是空白的入口）。 -->
                      <button v-if="helpMap.get(p.name)" class="btn-ghost btn-sm icon-btn"
                              title="说明：这个软件大致是做什么用的"
                              :aria-label="`${labelOf(p.name)} 说明`"
                              @click="openHelp(p.name)">
                        <Icon name="help" :size="13" />
                      </button>
                      <!-- 有对应服务才给管理入口；该软件无从管理时整块不渲染，
                           不给"点了必失败"的按钮（certbot/ufw 之类就没有） -->
                      <button v-if="p.unit" class="btn-ghost btn-sm icon-btn" title="服务管理：状态 / 启停 / 日志 / 配置"
                              @click="goUnit(p.unit)">
                        <Icon name="gear" :size="13" />
                      </button>
                      <!-- 更新到最新版：仅当探测到该包有新版时才渲染。
                           与「切换版本」并存但语义不同：这是"升到源里最新版"的一键操作，
                           切换版本是让用户自己挑（含回退）。升级会重启对应服务，
                           故title 明说后果。 -->
                      <!-- 门控从"任意任务在跑就全禁"改成"只禁同一个包"：
                           不同包可以同时提交，后端按 Package 组串行排队，
                           后提交的会停在「排队中」而不是被按钮挡在外面。 -->
                      <button v-if="upgradableMap.get(p.name)" class="btn-ghost btn-sm icon-btn"
                              :disabled="!canUpgrade || pkgBusy(p.name)"
                              :title="`更新 ${labelOf(p.name)}：从 v${upgradableMap.get(p.name)!.current} 升到 v${upgradableMap.get(p.name)!.candidate}。升级会重启该软件对应的服务${upgradableMap.get(p.name)!.major ? '（跨主版本升级，可能不兼容，确认前请先备份数据）' : ''}`"
                              @click="doUpgrade(p.name, undefined)">
                        <Icon name="refresh" :size="13" />
                      </button>
                      <!-- 升级钉住切换（apt-mark hold/unhold）。放在「更新」旁边：
                           两者作用于同一条升级通道——钉住后自动升级不再选中该包。
                           title 必须说清边界：只挡自动升级，**不挡**「更新」按钮与
                           切换版本（它们走显式版本安装，apt 不拦）——否则用户会
                           以为钉住了就连手动升级也做不了。 -->
                      <button class="btn-ghost btn-sm icon-btn"
                              :class="{ 'is-held': p.held }"
                              :disabled="!canPkg || pkgBusy(p.name) || holdingPkg === p.name"
                              :title="p.held
                                ? `取消钉住 ${labelOf(p.name)}：恢复被自动升级选中`
                                : `钉住 ${labelOf(p.name)}：阻止自动升级（手动指定版本仍可安装）`"
                              @click="doHold(p.name, !p.held)">
                        <Icon :name="p.held ? 'lock' : 'unlock'" :size="13" />
                      </button>
                      <!-- 切换版本：已安装的软件也可能需要换版本（升级/回退），
                           此前只有「未安装」的包才有安装入口，已装的无法操作。
                           复用同一个安装弹窗，其中会标出「（已安装）」的当前版本。 -->
                      <button class="btn-ghost btn-sm icon-btn" :disabled="!canPkg || pkgBusy(p.name)"
                              :title="`切换版本：为 ${labelOf(p.name)} 选择其他可安装版本`" @click="askInstall(p.name)">
                        <Icon name="download" :size="13" />
                      </button>
                      <!-- 卸载用图标按钮不占横向空间，语义与后果写进 title -->
                      <button class="btn-ghost btn-sm icon-btn danger" :disabled="!canPkg || pkgBusy(p.name)"
                              :title="`卸载 ${labelOf(p.name)}：从系统移除该软件包`" @click="askRemove(p.name)">
                        <Icon name="trash" :size="13" />
                      </button>
                    </span>
                  </div>
                  <div class="pkg-meta">
                    <!-- 发行版版本号可以很长（如 8.0.36-0ubuntu0.22.04.1），同样给悬停全值 -->
                    <span v-if="p.version" class="badge pkg-ver" :title="p.version">v{{ p.version }}</span>
                    <!-- 有新版：只在真探测到时显示，并给出「现→新」两个版本；
                         用 warn 色而非 danger（升级是常规维护，不是危险态）。 -->
                    <span v-if="upgradableMap.get(p.name)" class="badge nowrap"
                          :class="upgradableMap.get(p.name)!.major ? 'badge-danger' : 'badge-info'"
                          :title="`可更新：v${upgradableMap.get(p.name)!.current} → v${upgradableMap.get(p.name)!.candidate}${upgradableMap.get(p.name)!.major ? '（跨主版本，升级需数据迁移）' : ''}`">
                      {{ upgradableMap.get(p.name)!.major ? '跨主版本 ' : '有新版 ' }}v{{ upgradableMap.get(p.name)!.candidate }}
                    </span>
                    <!-- 钉住徽标：与「有新版」并列是有意为之——两者直接相关，
                         钉住的包即使探测到新版也不会被自动升级，用户看到两个徽标
                         同时出现就明白「为什么有新版却不升」。
                         用中性徽标（非 warn/danger）：钉住是用户的有意选择，
                         是个状态不是问题；title 说清语义边界。 -->
                    <span v-if="p.held" class="badge nowrap"
                          title="该软件已钉住：不会被自动升级（含「更新」按钮的批量升级）；需要升级时先取消钉住，或手动指定版本安装">
                      <Icon name="lock" :size="11" />已钉住
                    </span>
                    <!-- 原这里有「包管理器」徽标（apt / dnf / apk…）：那是实现细节，
                         普通用户看不懂且换发行版还变字，纯噪音，已移除。 -->
                    <!-- 服务状态徽标：随 meta 行一起换行，不再挤占包名空间 -->
                    <span v-if="p.unit" class="badge" :class="serviceStateBadge(p.unit.state)">{{ serviceStateLabel(p.unit.state) }}</span>
                  </div>
                </div>
              </div>
            </template>
          </div>
          <EmptyState v-else :title="q.trim() ? '没有匹配的已安装软件' : '暂无已安装软件'"
            :hint="q.trim() ? '清空搜索可查看全部已安装软件；下方「安装软件」仍按关键词筛选。' : '从下方「安装软件」中选择需要的组件'">
            <template v-if="q.trim()" #cta>
              <button class="btn-ghost" type="button" @click="q = ''">清空搜索</button>
            </template>
          </EmptyState>
          <!-- 可安装软件：按类别分组 -->
          <div v-if="visibleInstallableByCat.length" class="card">
            <!-- 版本选择已移到「点安装 → 弹窗选版本」。此处刻意不再放任何开关或说明：
                 开关/说明放在区块头容易被略过，而弹窗就在点击路径上，用户必然看见。 -->
            <!-- 标题图标：用本区最具代表性的服务器软件 logo（Docker），
                 与下方每行的软件图标同族。原`plus` 是"新增"通用符号，
                 但这一行的身份是"软件"，用通用加号会与页面其它新增按钮混淆。 -->
            <div class="sec-head">
              <PkgIcon name="docker" label="Docker" :size="16" /> 安装软件
            </div>
            <template v-for="cat in visibleInstallableByCat" :key="cat.key">
              <div class="cat-head">
                {{ cat.label }}
                <span class="cat-count">可选 {{ cat.items.length }}</span>
              </div>
              <div class="pkgs">
                <div v-for="p in cat.items" :key="p" class="pkg-install-row">
                  <button class="btn-ghost" :disabled="!canPkg || !!loadingPkg || pkgBusy(p)"
                          :title="needsExternalSource(p) ? `安装 ${labelOf(p)}：官方仓库通常不含此包，需先在目标机配置第三方软件源，否则安装会失败` : `安装 ${labelOf(p)}（可选择版本）`"
                          @click="askInstall(p)">
                    <!-- 安装行同样用软件图标，与上方已安装卡片视觉统一；
                         提交中时换文案（此时按钮 disabled，图标无意义反而占位）。 -->
                    <PkgIcon v-if="loadingPkg !== p" :name="p" :label="labelOf(p)" :size="16" />
                    {{ loadingPkg === p ? '提交中…' : labelOf(p) }}
                    <span v-if="needsExternalSource(p)" class="ext-hint" title="需第三方软件源">需配源</span>
                  </button>
                  <!-- 未安装的软件同样要能看说明：用户正是在"装不装"这一步最需要知道
                       它是干什么用的。**必须与安装按钮平级**（不能嵌进 button 内部——
                       按钮里套按钮是非法 HTML，点击会冒泡触发安装）。 -->
                  <button v-if="helpMap.get(p)" class="btn-ghost btn-sm icon-btn"
                          :title="`${labelOf(p)} 说明：做什么用的、什么场景该装`"
                          :aria-label="`${labelOf(p)} 说明`"
                          @click="openHelp(p)">
                    <Icon name="help" :size="13" />
                  </button>
                </div>
              </div>
            </template>
          </div>
        </template>
      </template>
    </div>


    <ConfirmDialog :open="!!confirmRemove" :title="confirmTitle" :detail="confirmDetail"
                   :confirm-word="confirmWord" danger
                   @confirm="doConfirmed" @cancel="confirmRemove = null" />

    <!-- 跨主版本升级确认：后端 409 强制二次确认，前端弹窗说明数据迁移风险。
         与卸载确认共用 ConfirmDialog，但走独立状态/处理器，互不干扰。 -->
    <ConfirmDialog :open="!!majorUpgrade" title="跨主版本升级确认"
                   :detail="majorDetail" danger
                   @confirm="confirmMajorUpgrade" @cancel="majorUpgrade = null" />

    <InstallPackageDialog :open="!!dlgPkg" :name="dlgPkg" :label="labelOf(dlgPkg)"
                          :versions="dlgVersions" :installed="dlgInstalled"
                          :loading="dlgLoading"
                          :external="needsExternalSource(dlgPkg)"
                          @confirm="doInstall" @cancel="closeInstallDlg" />

    <!-- 单个软件的说明：点卡片/安装行上的「?」打开。
         **与其它浮层同级放链尾**——绝不能写进上面任何一个 v-if 块里，否则那块不渲染时
         本弹窗整块消失（open 设了也弹不出来，且编译/类型全绿，属静默故障）。 -->
    <PkgHelpDialog :open="!!helpPkg" :info="helpInfo" @close="helpPkg = ''" />

    <!-- 完整说明收进帮助抽屉（A6）：头部「?」打开。浮层放链尾，不得插在
         v-if / v-else 链中间（会打断相邻性，模板编译直接报错）。
         ⚠ 分工：本抽屉讲**整页怎么用**（含「服务」页规则、三步上手）；
         每个软件「大致做什么用」已下放到卡片上的 PkgHelpDialog，此处不再重复
         逐项罗列 22 个软件的文案——同一事实两处维护必然漂移。 -->
    <HelpDrawer :open="helpOpen" title="软件与服务说明" @close="helpOpen = false">
      <p>本页分两个页签：<b>软件</b>负责安装、升级、卸载系统软件；<b>服务</b>负责开机自启、启停、日志和配置。软件装好后通常自带一个服务，会出现在「服务」页。</p>

      <h4>三步上手</h4>
      <ol>
        <li>在「软件」页选中组件并安装（可选版本）。标「需配源」的软件需先在服务器上配置软件源，否则会安装失败。</li>
        <li>到「服务」页确认对应服务已运行，未运行则进入详情页启停。</li>
        <li>要看日志或改配置，点服务名进入详情页；日志可实时跟随，配置支持单元文件和 drop-in。</li>
      </ol>

      <h4>软件页</h4>
      <ul>
        <li>可安装、卸载、升级、切换版本；跨大版本升级会二次确认，可能需要迁移数据。</li>
        <li>「钉住」的软件不参与自动或批量升级，升级前需先取消钉住。</li>
        <li>安装、卸载、升级都是后台任务，进度在本页实时显示。</li>
        <li>软件行右侧齿轮可直达对应服务的详情。</li>
      </ul>

      <h4>每个软件的说明在哪</h4>
      <p>每行右侧的 <b>?</b> 会讲清这个软件的用途、适用场景和配置方法，其中「怎么配」给出之后要填的字段和典型值（如端口 3306、启动命令 <code>node server.js</code>），可照着填。这些说明由后端随软件清单一并下发，始终与支持的软件保持同步。装好的软件进入<b>服务详情页</b>也能看到同一份说明。</p>

      <h4>服务页</h4>
      <ul>
        <li>列表来自服务器上<b>实际存在的服务</b>，不是预设清单；「说明」列取自服务的原始描述。</li>
        <li>可启动、停止、重启，以及设置开机自启。sshd 禁止停止以防失联；「未托管」表示不是面板创建的，并非故障，停止需二次确认。</li>
        <li>点服务名进入详情，可看状态和带时间的实时日志、改配置；配置推荐用 drop-in，升级软件时不会被覆盖。</li>
        <li>当前环境不支持服务管理时，整页置灰并给出原因。</li>
      </ul>

      <h4>注意</h4>
      <p>面板不会替你修改软件的监听地址和防火墙，装完请按需在「文件」或「终端」里调整。文中端口均为默认值，实际以你的配置为准。</p>
    </HelpDrawer>
  </PageLayout>
</template>

<style scoped>
.dim { color: var(--c-text-dim); }
/* 注：曾有一条 `.sw { border-top }` 给抽屉里的逐项软件条目分隔段落用；
   逐项文案已下放到 PkgHelpDialog（由后端下发），此处随之移除。 */
.pkgs { display: flex; gap: 8px; flex-wrap: wrap; }
/* 可安装软件：每行就是一个安装按钮（版本选择在弹窗里做）。 */
.pkg-install-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
/* 「需配源」小徽标：跟在安装按钮文字后，提示官方仓库通常不含此包。
   用 inline-flex + 小字号，避免把按钮撑宽导致整行换行错位。 */
.ext-hint { display: inline-flex; align-items: center; margin-left: 6px; padding: 1px 5px;
  font-size: var(--fs-12); line-height: 1.5; color: var(--c-text-dim);
  border: 1px solid var(--c-border); border-radius: 999px; white-space: nowrap; }

/* 顶部 Tab 已改用全站统一的分段控件 components/TabBar.vue：
   原先本地的 .tabs 是"胶囊 + 橙色填充"，与其它页面的分段控件形状不一致。 */

/* 软件类别小标题：把同类包聚在一起，避免白名单式长列表难扫读 */
.cat-head { display: flex; align-items: center; gap: 8px;
  font-size: var(--fs-12); font-weight: 600; color: var(--c-text-dim);
  margin: 14px 0 8px; padding-bottom: 4px; border-bottom: 1px solid var(--c-border); }
.cat-head:first-of-type { margin-top: 2px; }
/* 类别计数：一眼看出"这类包本机装了几个 / 还剩几个可选"，不用逐个包名去数 */
.cat-count { margin-left: auto; font-size: var(--fs-12); font-weight: 500;
  color: var(--c-text-dim); background: var(--c-hover); padding: 1px 8px; border-radius: 999px; }

/* 「仅看失败」筛选条：从概览磁贴深链进来时的上下文提示 + 一键退出 */
.filter-tip { display: flex; align-items: center; gap: 10px; margin: 0;
  padding: 10px 16px; font-size: var(--fs-13); color: var(--c-text-dim);
  border-bottom: 1px solid var(--c-border); }
.filter-tip .btn-ghost { margin-left: auto; }

/* 服务表格：固定列宽，避免长单元名(php8.1-fpm/mariadb-server)把右侧列挤出视口。
   类名用 w- 前缀，与单元格自身 class 区分（同进程页范式）。 */
.svc-card { overflow: hidden; }
.svc-card table { table-layout: fixed; }
.svc-card th, .svc-card td { font-size: var(--fs-13); }
.svc-card th.num, .svc-card td.num { text-align: right; }
.svc-card th.acts-col, .svc-card td.acts-col { text-align: right; }
/* 服务名实测最长 298px（mkinitcpio-generate-shutdown-…），加内边距 26 取 330；
   剩下的全给「说明」——它是最长的文本列，此前与名称平分导致截断。 */
col.w-name { width: 352px; }
/* 中屏（1280 表宽 ~1000）名称固定 330 会把「说明」压到 358px（实测需 435）——
   名称有 ellipsis + title，收窄到 260 换说明可读。 */
@media (max-width: 1360px) { col.w-name { width: 310px; } }
col.w-state { width: 96px; }
col.w-enabled { width: 84px; }
col.w-acts { width: 96px; }
.svc-card td.svc-name,
.svc-card td.svc-desc { max-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 表头可排序：与进程页同款约定（点击切向、当前列高亮、箭头 ▲/▼ 指示方向）。
   「开机自启」同时带 num（右对齐）与 sortable，两轴不冲突。 */
.svc-card th.sortable { cursor: pointer; user-select: none; white-space: nowrap; }
.svc-card th.sortable:hover { color: var(--c-text); }
.svc-card th.sortable.active { color: var(--c-primary); }

/* 首次加载占位高度（骨架本体走公共 .skeleton.shimmer，见 main.css） */
.box { height: 320px; }

/* 任务进度条（多任务并行：一张卡片里纵向排列多条，逐条用分隔线隔开） */
.taskstrip { padding: 12px 16px; margin-bottom: 14px; border-color: var(--c-primary-soft); }
.ts-row + .ts-row { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--c-border); }
.ts-head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.ts-head strong { font-size: var(--fs-13-5); }
.progress { height: 6px; background: var(--c-hover); border-radius: 999px; overflow: hidden; }
.progress i { display: block; height: 100%; background: var(--c-primary); transition: width .4s; }
.taskstrip .out { margin-top: 10px; }
.out { margin: 0; padding: 12px 14px; background: var(--c-bg); border: 1px solid var(--c-border);
       border-radius: var(--radius-sm); font-family: var(--mono); font-size: var(--fs-12-5);
       white-space: pre-wrap; word-break: break-all; max-height: 300px; overflow: auto; }

/* 软件卡片：两行布局（第一行包名 + 操作图标，第二行版本/管理器/状态徽标）。
   此前单行放置时，包名是唯一的可收缩 flex 项，被长版本号挤到 0 宽度 → 名称整个消失。 */
.pkg-grid { display: grid; gap: 10px;
  /* min(290px,100%)：容器比 290px 还窄时轨道跟着收缩，否则 320px 视口横向溢出 */
  grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr)); }
.pkg { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px;
       border: 1px solid var(--c-border); border-radius: var(--radius-sm); background: var(--c-glass); }
.pkg-head { display: flex; align-items: center; gap: 8px; }
.pkg-actions { display: flex; gap: 6px; flex-shrink: 0; }
/* 图标按钮：卡片里横向空间紧张，操作按钮一律用图标 + title 说明 */
.icon-btn { padding: 4px 7px; }
/* 钉住态：图标着品牌色 + 软底，与未钉住的灰图标形成一眼可辨的对比——
   被钉住的包是用户的有意选择，值得在操作栏里被"看见"，
   不必逐个悬停读 title 才知道谁被钉了。 */
.icon-btn.is-held { color: var(--c-primary); background: var(--c-primary-soft); }
/* white-space: nowrap 是 ellipsis 生效的前提——缺它时长包名只会换行出第二行，
   而不是显示省略号。 */
.pkg-name { font-size: var(--fs-13-5); font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pkg-meta { display: flex; gap: 6px; flex-wrap: nowrap; align-items: center; min-width: 0; }
/* 版本号是唯一可收缩项：本机版本号可很长（如 8.0.36-0ubuntu0.22.04.1），
   加「有新版」徽标后三者常超卡片宽度 → flex-wrap 把徽标折到第二行，
   导致相邻卡片高度参差。故让版本号独自承担收缩并截断（title 已给全值），
   「有新版」/「运行中」等语义徽标一律不压缩、不换行。 */
.pkg-meta .pkg-ver { min-width: 0; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pkg-meta .nowrap { flex: none; white-space: nowrap; }

/* 表格行可点 */
tr.rowlink { cursor: pointer; }
tr.rowlink:hover { background: var(--c-hover); }

/* 服务详情已迁到独立页 ServiceDetailView：弹窗相关的样式
   （.mask / .box / .m-tabs / .m-config / .cfg-edit / .switch 等）已随弹窗一并移除，
   留在这里只会让人以为本页还在渲染这些元素。
   注意：注释里不要写 "星号+斜杠" 形式的通配符（如 .m-* ），
   那会提前闭合本注释、让后面的中文变成裸 CSS，导致整个 SFC 编译失败。 */
</style>
