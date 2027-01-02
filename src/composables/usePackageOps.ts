/**
 * 软件操作弹窗（安装选版本 / 跨主版本确认 / 卸载确认）的状态与提交逻辑。
 *
 * 这些弹窗原本全部写在 `ServicesView.vue` 的 `<script setup>` 里：版本查询、跨主版本
 * 二次确认、卸载确认、任务提交四段互相咬合，却因为 SFC 里的函数测不了（vitest 只收
 * `*.test.ts`）而只能靠手点。抽出来后，几条「错了会静默走偏」的行为有测试钉住：
 *
 *  - 跨主版本 409 只能弹确认，**不能**落进通用错误条（否则用户只看到一句失败）；
 *  - 安装弹窗的跨主版本确认必须回到 install 端点重发（`mode: 'install'`），
 *    而不是 upgrade 端点——两者语义不同（换版本 vs 升到源里最新）；
 *  - 版本列表查询失败不阻断安装：空列表 = 交后端按源默认版本装；
 *  - 卸载确认先清状态再发请求，避免弹窗在请求期间仍挂着可重复点。
 *
 * 任务进度（SSE 任务条）不在这里：它由视图的 `watchTask` 承接，本模块只在提交
 * 成功时把 `task_id` 交出去。这样弹窗逻辑与长连接生命周期解耦，测试不用伪造 EventSource。
 *
 * ⚠ `CATEGORIES`（可安装包集合）刻意留在 `ServicesView.vue`：后端仓
 *   `ci/check-pkg-whitelist.sh` 硬编码了该文件的提取路径。本模块只承接派生与动作。
 */
import { computed, ref, type Ref } from 'vue'
import { api, ApiError, errorText, isUnsupported } from '@/api/client'
import { API } from '@/api/endpoints'
import { majorUpgradeDetail } from './serviceCards'

/** 跨主版本升级确认弹窗的目标。`mode` 决定确认后回 install 还是 upgrade 端点。 */
export interface MajorUpgradeTarget {
  name: string
  version?: string
  from: string
  to: string
  note: string
  mode?: 'install' | 'upgrade'
}

export interface PackageOpsDeps {
  /** 页面级错误条。与视图共用同一个 ref，保持既有的「失败落页脚」口径。 */
  error: Ref<string>
  /** 包名 → 展示名（后端 catalog 的品牌名，缺省回退包名）。 */
  labelOf: (name: string) => string
  /** 提交成功后的任务跟踪入口（视图里的 SSE 任务条）。 */
  watchTask: (id: number, pkg: string, label: string) => void
}

export function usePackageOps({ error, labelOf, watchTask }: PackageOpsDeps) {
  /** 正在提交安装/升级的包名：按钮据此显示「提交中…」并禁用。 */
  const loadingPkg = ref('')

  // ── 安装 / 切换版本弹窗 ──
  // 点「+ 安装」先弹窗选版本，再提交。版本查询失败不阻断——空列表交后端按源默认装。
  const dlgPkg = ref('')            // 弹窗当前包名；空=未打开
  const dlgVersions = ref<string[]>([])
  // 已安装版本由**后端**给出（apt policy 的 Installed: 行），比前端拿已装列表反查
  // 可靠——逻辑名与真实包名不一致时（php-fpm ↔ php8.4-fpm）前端反查会漏。
  const dlgInstalled = ref<string | null>(null)
  const dlgLoading = ref(false)

  // ── 跨主版本升级确认 ──
  // 后端对跨主版本（如 PostgreSQL 17→18、Node.js 20→24）强制二次确认；这里只在用户
  // 真的点了「更新」且后端回了 409 时弹出，而非每次渲染都拦。
  const majorUpgrade = ref<MajorUpgradeTarget | null>(null)
  const majorDetail = computed(() => {
    const m = majorUpgrade.value
    if (!m) return ''
    return majorUpgradeDetail({ label: labelOf(m.name), from: m.from, to: m.to, note: m.note })
  })

  // ── 卸载确认（需输入包名） ──
  const confirmRemove = ref<string | null>(null)
  const confirmTitle = computed(() => (
    confirmRemove.value ? `卸载软件 ${labelOf(confirmRemove.value)}` : ''
  ))
  // 文案不提「任务队列 / 包管理器 remove」等实现细节，只说用户关心的后果：
  // 配置文件与数据一般保留、请确认无业务依赖。
  const confirmDetail = computed(() => (
    confirmRemove.value
      ? `将从系统中卸载 ${labelOf(confirmRemove.value)}。配置文件与用户数据一般会保留，请确认没有正在运行的业务依赖它。`
      : ''
  ))
  const confirmWord = computed(() => confirmRemove.value ?? undefined)

  /**
   * 打开安装弹窗并按需拉取版本列表。
   * 版本查询失败不当错误：那只会让用户没法选具体版本，但按源当前版本安装仍然可用。
   */
  async function askInstall(p: string) {
    error.value = ''
    dlgPkg.value = p
    dlgVersions.value = []
    dlgInstalled.value = null
    dlgLoading.value = true
    try {
      const r = await api.get<{ name: string; versions: string[]; installed: string | null }>(
        API.packages.versions(p),
      )
      dlgVersions.value = r.versions ?? []
      dlgInstalled.value = r.installed ?? null
    } catch {
      dlgVersions.value = []   // 查不到列表：弹窗无版本可选，确认时交后端按源默认装
    } finally {
      dlgLoading.value = false
    }
  }

  function closeInstallDlg() {
    dlgPkg.value = ''
    dlgVersions.value = []
    dlgInstalled.value = null
    dlgLoading.value = false
  }

  /**
   * 从 409 的 detail 里识别「跨主版本」并要求二次确认；不是则返回 false。
   * base 只带触发来源（install / upgrade）与包信息，from/to/note 一律取后端原文。
   */
  function catchMajorUpgrade(
    e: unknown,
    base: Pick<MajorUpgradeTarget, 'name' | 'version' | 'mode'>,
  ): boolean {
    if (!(e instanceof ApiError) || e.code !== 10005) return false
    const d = e.detail as { kind?: string; from?: string; to?: string; note?: string } | undefined
    if (d?.kind !== 'major_upgrade') return false
    // 保留后端给的 from/to/note（迁移风险说明），前端不猜。
    majorUpgrade.value = {
      name: base.name,
      version: base.version,
      mode: base.mode,
      from: d.from ?? '',
      to: d.to ?? '',
      note: d.note ?? '',
    }
    return true
  }

  /**
   * 弹窗确认后真正提交安装（version 为 undefined 表示未选具体版本，交后端按源当前版本装）。
   * 已装包选到跨主版本时，后端同样会 409 强制二次确认（install 语义上等于升级），
   * 此处须与 doUpgrade 一致地拦截弹窗，否则会落到通用错误文案、装不成。
   *
   * `name` 供「跨主版本确认后重发」使用：本函数开头会关闭弹窗（清空 dlgPkg），
   * 若重发时再读 dlgPkg 就会拿到空串而静默 no-op —— 这正是拆分前的一处真 bug
   * （确认按钮点了没反应）。故由调用方显式带回包名。
   */
  async function doInstall(v: string | undefined, confirmed = false, name?: string) {
    const p = name ?? dlgPkg.value
    if (!p) return
    closeInstallDlg()
    loadingPkg.value = p
    error.value = ''
    try {
      const r = await api.post<{ task_id: number; created: boolean }>(
        API.packages.install(), { name: p, version: v, confirm_major: confirmed || undefined })
      if (!r.created) error.value = '该安装任务已在进行中（已复用已有任务）'
      watchTask(r.task_id, p, `安装 ${p}${v ? ' @ ' + v : ''}`)
    } catch (e) {
      if (catchMajorUpgrade(e, { name: p, version: v, mode: 'install' })) return
      if (isUnsupported(e)) error.value = '软件安装功能即将推出'
      else error.value = errorText(e)
    } finally {
      loadingPkg.value = ''
    }
  }

  /**
   * 升级到指定版本（v 为空=升到源里最新版）。
   * confirmed=true 表示用户已在跨主版本警告弹窗里确认，后端据此放行；
   * 否则跨主版本升级会被后端 409 强制二次确认（不能只靠前端拦截）。
   */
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
      if (catchMajorUpgrade(e, { name: n, version: v })) return
      if (isUnsupported(e)) error.value = '软件升级功能即将推出'
      else error.value = errorText(e)
    } finally {
      loadingPkg.value = ''
    }
  }

  /** 确认跨主版本升级：按触发来源回到 install 或 upgrade 端点重发。 */
  async function confirmMajorUpgrade() {
    const m = majorUpgrade.value
    if (!m) return
    majorUpgrade.value = null
    if (m.mode === 'install') await doInstall(m.version, true, m.name)
    else await doUpgrade(m.name, m.version, true)
  }

  /** 取消跨主版本确认（模板里不要直接给 ref 赋值：解构出来的 maybe-ref 在模板里不可写）。 */
  function cancelMajorUpgrade() { majorUpgrade.value = null }

  async function removePkg(n: string) {
    error.value = ''
    try {
      const r = await api.del<{ task_id: number; created: boolean }>(API.packages.remove(n))
      if (!r.created) error.value = '该卸载任务已在进行中（已复用已有任务）'
      watchTask(r.task_id, n, `卸载 ${n}`)
    } catch (e) { error.value = errorText(e) }
  }

  function askRemove(n: string) { confirmRemove.value = n }
  function cancelRemove() { confirmRemove.value = null }

  async function doConfirmed() {
    const n = confirmRemove.value
    confirmRemove.value = null
    if (n) await removePkg(n)
  }

  return {
    loadingPkg,
    dlgPkg, dlgVersions, dlgInstalled, dlgLoading,
    majorUpgrade, majorDetail, confirmRemove, confirmTitle, confirmDetail, confirmWord,
    askInstall, closeInstallDlg, doInstall, doUpgrade,
    confirmMajorUpgrade, cancelMajorUpgrade,
    removePkg, askRemove, cancelRemove, doConfirmed,
  }
}
