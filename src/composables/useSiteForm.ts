/**
 * 站点表单的**响应式外壳**：表单状态、应用模板预填、多路由行编辑。
 *
 * 纯数据形状 / 默认值 / 表单 → apply 载荷 / 校验常量都在 `siteFormModel`（可单测）；
 * 这里只剩需要 Vue 响应式与请求的那一层：
 * - `form` 与其派生状态（当前模板、运行时是否已装）；
 * - 打开弹窗时探测运行时包（`probeRuntime`）——唯一一处请求；
 * - 模板预填纪律（不覆盖用户手输）与路由行增删。
 *
 * 保存 / 下发 / 错误滚动仍留在视图：它们要碰 `toast`、页面级 `error` 与模板 ref，
 * 抽进来只会让边界更模糊。
 */
import { computed, ref } from 'vue'
import { api } from '@/api/client'
import { API } from '@/api/endpoints'
import { CAP, type PackageInfo } from '@/api/types'
import { useAuthStore } from '@/stores/auth'
import { APP_TEMPLATES, emptyForm, newRoute, type AppTemplate } from './siteFormModel'

/**
 * 表单状态 + 应用模板 + 多路由行编辑。
 *
 * @param opts.onFieldChanged 某字段的值被本模块改写后的回调——视图据此撤掉该字段的
 *   红字提示（问题正在被修，不该继续吓人）。本模块刻意不认识「错误」这个概念。
 */
export function useSiteForm(opts: { onFieldChanged?: (key: string) => void } = {}) {
  const auth = useAuthStore()

  const form = ref(emptyForm())

  /** 当前选中的应用模板 key；空串 = 未用模板（自定义后端） */
  const appTpl = ref('')
  /** 上一次由模板写进 `upstreams` 的值——用于判断用户是否手改过（手改过就不再覆盖） */
  const tplFilled = ref('')
  /** 已安装的运行时包名集合（仅在 runtimeDetectable 为真时有意义） */
  const runtimeInstalled = ref<Set<string>>(new Set())
  /** 运行时检测是否可用：需 package.install 能力位 + package.manage 权限点，缺一即失败 */
  const runtimeDetectable = ref(false)
  /** 是否已尝试探测过（避免每次打开弹窗都发一次请求） */
  const runtimeProbed = ref(false)
  const curTpl = computed(() => APP_TEMPLATES.find(t => t.key === appTpl.value) ?? null)
  /** 选中的模板其运行时**未安装**——用于把该 chip 与提示标成警示色 */
  const tplRuntimeMissing = computed(() => {
    const t = curTpl.value
    return !!(t && t.runtimePkg && runtimeDetectable.value && !runtimeInstalled.value.has(t.runtimePkg))
  })

  /**
   * 拉运行时安装状态，只为在模板提示里显示「已装 / 未装」。
   *
   * 双重门控：能力位 `package.install`（决定枚举端点是否可用）+ 权限点 `package.manage`
   * （后端 packages_list 正是按它签发的）——两者分属**两套命名空间**，写错不会报错、
   * 只会静默 disable（守卫 ci/check-permissions.sh）。
   * 失败**静默降级**：这只是锦上添花的提示，不该影响站点编辑主流程。
   *
   * ⚠ **口径是「包管理器里的系统包」**（apt 的 `nodejs` / `default-jdk`），**不等于**
   * 「这台机器上有没有 Node」——用 nvm / 官方安装包装好的运行时不在这里出现
   * （实测本机 `PATH` 有 node 22 而 apt 未装 nodejs）。故文案一律写「系统包 xxx 未装」，
   * 不做「你没有 Node」这种断言；`runtimePkg: null` 的语言干脆不显示状态。
   */
  async function probeRuntime() {
    if (runtimeProbed.value) return
    runtimeProbed.value = true
    if (!auth.enabled(CAP.PACKAGE_INSTALL, 'package.manage')) return
    try {
      const r = await api.get<{ packages: PackageInfo[] }>(API.packages.list())
      runtimeInstalled.value = new Set((r.packages ?? []).map(x => x.name))
      runtimeDetectable.value = true
    } catch (e) {
      // 降级保留：探测失败只是不显示「系统包 xxx 未装」，不影响站点编辑。
      // 但「模板没有任何未装提示」有两种原因（探测失败 / 系统包真装齐了），
      // 用户与排查者从界面分不出，所以留一条 warn —— 否则只能读源码。
      runtimeDetectable.value = false
      console.warn('[panel] 运行时探测失败，模板将不显示「系统包未装」：', e)
    }
  }

  /**
   * 复位应用模板选中态。每次打开弹窗都要做——否则上次的选择会残留在下一次新建里。
   */
  function resetTemplate() {
    appTpl.value = ''
    tplFilled.value = ''
  }

  /**
   * 套用应用模板：把反代目标预填为 `http://127.0.0.1:<port>`。
   *
   * **刻意不覆盖用户手输的内容**——只在「后端」为空、或仍等于上次由模板写入的值时才填。
   * 否则用户先手填了 `http://10.0.0.5:9000` 再点一下模板，输入就被静默吞掉（很难发现）。
   * 再点一次同一个 chip 表示取消选择。
   */
  function useTemplate(t: AppTemplate) {
    if (appTpl.value === t.key) { resetTemplate(); return }
    const cur = form.value.upstreams.trim()
    if (cur === '' || cur === tplFilled.value) {
      const v = `http://127.0.0.1:${t.port}`
      form.value.upstreams = v
      tplFilled.value = v
    }
    appTpl.value = t.key
    opts.onFieldChanged?.('upstreams')
  }

  /**
   * 编辑已有站点时，若其后端**恰好**是某个模板的默认端口，就把该模板点亮——
   * 让用户一眼看出"这是个 Node 应用"，不必回想当初选了什么。
   * 只在「单一后端且完全匹配」时命中，多后端（负载均衡）不强猜。
   */
  function detectTemplateFromUpstreams() {
    const list = form.value.upstreams.split(/[,\s]+/).filter(Boolean)
    if (list.length !== 1) return
    const hit = APP_TEMPLATES.find(t => list[0] === `http://127.0.0.1:${t.port}`)
    if (hit) appTpl.value = hit.key
  }

  /**
   * 新增一条路由。前缀给一个**不与现有重复**的默认值（`/api`、`/api2`…），
   * 免得用户点一下就撞上「前缀重复」报错还要自己想名字。
   */
  function addRoute() {
    const used = new Set(form.value.routes.map((r) => r.prefix.trim()))
    let p = '/api'
    for (let i = 2; used.has(p) && i < 50; i++) p = `/api${i}`
    form.value.routes.push(newRoute(p, 'proxy'))
  }

  /** 删除一条路由。**至少保留一条**——空表无法保存，且用户多半只是想改不是想删光。 */
  function removeRoute(i: number) {
    if (form.value.routes.length <= 1) return
    form.value.routes.splice(i, 1)
  }

  return {
    form,
    appTpl,
    curTpl,
    tplRuntimeMissing,
    runtimeDetectable,
    probeRuntime,
    resetTemplate,
    useTemplate,
    detectTemplateFromUpstreams,
    addRoute,
    removeRoute,
  }
}
