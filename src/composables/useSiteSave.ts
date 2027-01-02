/**
 * 站点「保存」流程（校验 → 落库 → 下发 → 错误落点）。
 *
 * 从 SiteFormDialog 抽出来的是**一条链路**，不是几个零散函数：
 *   1. 前置校验逐字段收集，错误挂到对应输入框；
 *   2. 手动维护站点先弹「按表单重新生成 / 仅保存」二选一；
 *   3. `patch`/`create` 落库 + `apply` 下发；
 *   4. 保存失败经 `resolveSaveError` 决定挂字段旁还是顶部通用条。
 *
 * 这些步骤共用同一组状态（`busy` / `formError` / `fieldErrs` / `errSeq` /
 * `saveAsk` / `confSpecBase`），拆开写会让「谁清谁、谁递增序号」靠记忆维持；
 * 收进一个 composable 后顺序只有一份，也能脱离 `.vue` 单测。
 *
 * 状态仍由视图持有并注入：`formError` / `busy` 同时被证书区与日志清空使用，
 * `fieldErrs` 同时被模板的 `clearFieldErr` 使用——把 ref 的所有权搬走只会制造
 * 两份需要同步的真相。
 */
import { computed, type ComputedRef, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { toast } from '@/composables/useToast'
import {
  DOMAIN_RE, SITE_NAME_RE, applyBody, confSpecNow, type ExistingCertInput, type SiteForm,
} from '@/composables/siteFormModel'
import { resolveSaveError } from '@/composables/siteSaveError'
import type { Site } from '@/api/types'

/**
 * 「用已有证书」的录入判据（与后端 `expose_acme::existing_cert_choice` 同源）：
 * 来源三选一（paste 粘贴 PEM / path 服务器路径 / list 证书列表）互斥；每种内部须成对。
 * 返回要提交给 `ssl/apply` 的字段（未选中的来源一律 null）；不合法时 `error` 给出可展示原因。
 */
export function existingCertFields(f: ExistingCertInput): {
  cert_id: number | null
  fullchain: string | null
  key: string | null
  cert_pem: string | null
  key_pem: string | null
  error: string
} {
  const empty = { cert_id: null, fullchain: null, key: null, cert_pem: null, key_pem: null }
  if (f.certSource === 'list') {
    return f.certId > 0
      ? { ...empty, cert_id: f.certId, error: '' }
      : { ...empty, error: '请从证书列表选择一张证书' }
  }
  if (f.certSource === 'path') {
    const fc = f.fullchain.trim()
    const kp = f.key.trim()
    if (fc && kp) return { ...empty, fullchain: fc, key: kp, error: '' }
    if (fc || kp) return { ...empty, error: '证书链与私钥必须成对提供' }
    return { ...empty, error: '请成对填写证书链与私钥路径' }
  }
  const cp = f.certPem.trim()
  const kp = f.keyPem.trim()
  if (cp && kp) return { ...empty, cert_pem: cp, key_pem: kp, error: '' }
  if (cp || kp) return { ...empty, error: '证书 PEM 与私钥 PEM 必须同时粘贴' }
  return { ...empty, error: '请粘贴证书 PEM 与私钥 PEM' }
}

export interface SiteSaveDeps {
  form: Ref<SiteForm>
  /** 正在编辑的站点；null = 新建 */
  editing: Ref<Site | null>
  busy: Ref<boolean>
  /** 弹窗内通用错误条（归属不到具体字段） */
  formError: Ref<string>
  /** 字段级错误：键 = 表单字段名 */
  fieldErrs: Ref<Record<string, string>>
  /** 错误序号：每次失败自增，用来重建错误条以重播抖动动画 */
  errSeq: Ref<number>
  /** 「手动维护站点」保存二选一的开关 */
  saveAsk: Ref<boolean>
  /** 配置区本次会话的实时状态（保存配置后即刻更新） */
  confManual: Ref<boolean>
  confStale: Ref<boolean>
  /** 打开弹窗时的影响配置字段快照（新建站点为 ''） */
  confSpecBase: Ref<string>
  webSupported: Ref<boolean> | ComputedRef<boolean>
  isOwner: Ref<boolean> | ComputedRef<boolean>
  /** 把出问题的字段滚进视野（DOM 行为留在视图） */
  revealField: (key: string) => void
  /** 保存成功后的副作用：关弹窗 / 通知父级刷新 / 成功 toast */
  onSaved: (msg: string) => void
}

export function useSiteSave(deps: SiteSaveDeps) {
  const {
    form, editing, busy, formError, fieldErrs, errSeq,
    saveAsk, confManual, confStale, confSpecBase,
    webSupported, isOwner, revealField, onSaved,
  } = deps

  /** 本次编辑是否改了影响配置的字段（基线在打开弹窗时快照；新建站点恒 false）。 */
  function confSpecChanged(): boolean {
    return confSpecBase.value !== '' && confSpecNow(form.value) !== confSpecBase.value
  }

  /** 「保存手动维护的站点」二选一的说明文案（conf_stale 时点明现状）。 */
  const saveAskLead = computed(() => {
    const n = editing.value?.name ?? '该站点'
    const why = confSpecChanged()
      ? '检测到表单中影响配置的字段有变更。'
      : '该站点此前已处于「未同步」状态（表单与磁盘配置不一致）。'
    return `「${n}」处于手动维护：「保存并应用」不会自动更新磁盘上的 Nginx 配置。${why}`
      + '「按表单重新生成」会用当前表单覆盖配置（原手动配置先自动备份）；'
      + '「仅保存」只把表单值入库、配置文件保持不变（站点会标记「未同步」）。'
  })

  /**
   * 保存站点 = ① 写数据模型 ② 下发配置（环境支持时）。
   *
   * 这两步与后端的职责划分一一对应：`create`/`patch` 管 `sites` 表（`patch` 还负责
   * `enabled` 的**真同步**：停用=摘配置+reload），`apply` 管渲染下发。
   * 此前它们被拆成页面上两个卡片（顶部「应用站点配置」+ 本弹窗），字段重复、
   * 同一份信息要填两遍，且「新建」按钮建出来的站点还得再去顶部点一次应用才能访问
   * ——现在合并为：**保存即下发**。SSL 证书管理同理并入本弹窗（见视图 .ssl 区块）。
   */
  async function save() {
    busy.value = true; formError.value = ''; fieldErrs.value = {}
    const name = form.value.name.trim()
    const domains = form.value.domains.split(/[,\s]+/).filter(Boolean)
    try {
      // ── 前置校验：**逐字段收集**，而非抛出第一个就中断 ──
      // 好处有二：① 一次把所有问题都标出来，用户改一轮即可；② 每条都挂在**对应输入框旁**
      // （靠模板上的 data-f 定位），"域名错就提示在域名处、根目录错就提示在根目录处"，
      // 而不是所有错误统一堆在弹窗底部、让用户自己去猜哪个框填错了。
      const errs: Record<string, string> = {}
      if (!name) errs.name = '请填写站点名称'
      else if (!SITE_NAME_RE.test(name)) errs.name = '名称需以字母或数字开头，只能含字母、数字、. _ -，长度 1~63'
      if (!domains.length) errs.domains = '至少需要填写一个域名'
      else {
        for (const d of domains) {
          if (!DOMAIN_RE.test(d.toLowerCase())) {
            errs.domains = `域名「${d}」格式不正确：需至少两级，如 example.com`
            break
          }
        }
      }
      if (webSupported.value) {
        // 目标值的必填校验。proxy/php 的目标会**直接进 nginx 配置文本**，注入校验在后端；
        // 这里只做"别把空值递上去"的提示，不做安全判断（前端判断等于没有判断）。
        if (form.value.kind === 'proxy' && !form.value.upstreams.trim()) errs.upstreams = '反向代理需要填写至少一个后端地址'
        if (form.value.kind === 'php' && !form.value.fpm.trim()) errs.fpm = 'PHP 站点需要填写 php-fpm 目标'
        if (form.value.kind === 'redirect') {
          const t = form.value.redirectTarget.trim()
          if (!t) errs.redirectTarget = '整站重定向需要填写目标 URL'
          else if (!/^https?:\/\/\S+/i.test(t)) errs.redirectTarget = '目标 URL 必须以 http:// 或 https:// 开头'
        }
        if (form.value.kind === 'routed') {
          // 逐条收集（与整体校验同风格：一次把所有问题标出来，而不是抛第一个就中断）
          const rs = form.value.routes
          if (!rs.length) errs.routes = '至少需要一条路由'
          else {
            const seen = new Set<string>()
            for (let i = 0; i < rs.length; i++) {
              const r = rs[i]
              const p = r.prefix.trim()
              if (!p.startsWith('/')) { errs.routes = `第 ${i + 1} 条路由的前缀「${r.prefix}」必须以 / 开头`; break }
              if (seen.has(p)) { errs.routes = `路由前缀「${p}」重复`; break }
              seen.add(p)
              if (r.kind === 'proxy' && !r.upstreams.trim()) { errs.routes = `第 ${i + 1} 条路由（${p}）的反代需要后端地址`; break }
              if (r.kind === 'php') {
                if (!r.fpm.trim()) { errs.routes = `第 ${i + 1} 条路由（${p}）需要 php-fpm 目标`; break }
                if (!r.frontController.trim().startsWith('/')) {
                  errs.routes = `第 ${i + 1} 条路由（${p}）的入口脚本必须以 / 开头（如 /public/index.php）`; break
                }
              }
            }
            if (!errs.routes && !seen.has('/')) errs.routes = '必须有一条前缀为 / 的兜底路由（否则漏掉的路径会落到别的站点）'
          }
        }
        // 自定义片段（019）：前端只挡「明知超限还提交」的必然失败；owner 判定与
        // 64 KiB 的权威校验仍在后端（前端判断不等于后端校验）。非 owner 不发送该字段。
        if (isOwner.value && form.value.customConf.trim()
          && new TextEncoder().encode(form.value.customConf).length > 64 * 1024) {
          errs.customConf = '自定义片段超过 64 KiB 上限（原始配置文本按字节计）'
        }
        // 访问控制（021）：Basic Auth 开启时必须填用户名；新站点首次开启还需口令
        if (form.value.authBasic) {
          const u = form.value.authUser.trim()
          if (!u) errs.authUser = '开启 Basic Auth 必须填写用户名'
          else if (u.includes(':') || /\s/.test(u)) errs.authUser = '用户名不能含冒号或空白'
          else if (!editing.value && !form.value.authPass) errs.authPass = '新站点首次开启 Basic Auth 需设置口令'
        }
        // 用已有证书（与【公网访问】同规则）：certId 与 fullchain/key 二选一、路径成对
        if (!editing.value && form.value.autoSsl === 'existing') {
          const v = existingCertFields(form.value)
          if (v.error) errs.certId = v.error
        }
      }
      const firstBad = Object.keys(errs)[0]
      if (firstBad) {
        fieldErrs.value = errs
        errSeq.value++             // 红字重建 → 抖动动画重播：连点保存也总有可见反馈
        revealField(firstBad)      // 把第一个出错的字段（含其红字）滚进视野
        return
      }
      // 手动维护站点：apply 不会自动更新磁盘配置（后端整段跳过渲染/下发）。若本次动了
      // 影响配置的字段（或站点此前已未同步），先弹二选一——默默跳过就是制造
      // 「面板显示 A、nginx 实际 B」的静默分叉（as11 真实踩过，017 迁移为它而立）。
      // ⚠ 判定源必须「实时 + 快照」双取：confManual / confStale 是配置区本次会话的
      //   实时状态（loadConf、保存配置后即刻更新），editing.* 是打开弹窗时的列表快照。
      //   曾只用快照：同一会话内先「保存配置」转手动、再改 WAF 保存，快照里 manual
      //   仍是 false → 不弹二选一、静默入库（实测复现）——正是 017 要消灭的分叉。
      if (
        (confManual.value || editing.value?.manual_conf) &&
        form.value.enabled &&
        (confStale.value || editing.value?.conf_stale || confSpecChanged())
      ) {
        saveAsk.value = true
        return
      }
      await commitSave(false)
    } catch (e) {
      mapSaveError(e)
    } finally { busy.value = false }
  }

  /**
   * 保存失败的统一落点（本次保存 + 二选一续跑共用同一套字段映射与抖动反馈）。
   *
   * 「挂哪儿、什么文案」的决策在 `@/composables/siteSaveError`（纯函数，可单测）；
   * 这里只负责把结论落到对应的 ref 上。
   */
  function mapSaveError(e: unknown) {
    const t = resolveSaveError(e)
    if (t.kind === 'field') {
      fieldErrs.value = { [t.key]: t.message }
      revealField(t.key)
    } else {
      formError.value = t.message
    }
    // 递增序号：错误条被重建 → 抖动动画重播，用户连点保存每次都得到可见反馈。
    errSeq.value++
  }

  /**
   * 校验通过后的实际保存：patch/create 落库 + apply 下发。
   *
   * `regenerate=true` 仅对「手动维护」站点有意义：按当前表单重新渲染并覆盖手写配置
   * （后端 regen_conf；覆盖前自动备份），站点恢复为面板托管、「未同步」解除。
   * 「仅保存」（false）时后端保持文件不动——若与表单分叉，后端会标记为「未同步」。
   */
  async function commitSave(regenerate: boolean) {
    const name = form.value.name.trim()
    const domains = form.value.domains.split(/[,\s]+/).filter(Boolean)
    const root = form.value.root.trim() || undefined
    // regen 只对手动维护站点传递（其余站点后端会忽略，但不发明无用参数）。
    // ⚠ 与 save() 的弹窗判定同源：必须「实时（confManual）+ 快照（editing）」双取——
    //   同一会话内刚「保存配置」转手动时列表快照还是旧值，只查快照会漏传 regen_conf，
    //   用户点了「按表单重新生成」却实际不生成（静默失效）。
    const regen = regenerate && (confManual.value || editing.value?.manual_conf === true)
    // ① 数据模型。新建走 create（它能确立初始 enabled），编辑走 patch（它负责启停真同步）。
    let createdSite: Site | null = null
    if (editing.value) {
      // name 一并提交：后端 patch 自本次起支持改名（nginx 配置按域名派生、
      // root 已是绝对路径、证书按 domain，改名都不影响，也不会重新下发配置）
      await api.patch(API.sites.patch(editing.value.id), { name, domains, root, enabled: form.value.enabled })
    } else {
      // 接住返回的站点对象：新建态「保存后自动申请证书」要拿 id 调 ssl/apply
      createdSite = await api.post<Site>(API.sites.create(), { name, domains, root, enabled: form.value.enabled })
    }
    // ② 下发。**停用态也照样调 apply**——它只落库不下发（与后端「停用守恒」一致），
    //    但类型 / 反代后端 / php-fpm / WAF 只有 apply 才会写进库。
    let msg: string
    if (webSupported.value) {
      const r = await deploy(name, domains, regen)
      msg = r && r.regenerated
        // 本次按表单重新生成：覆盖了手写配置（覆盖前已备份；备份失败也如实说）
        ? `已保存站点 ${name}：已按表单重新生成配置并覆盖磁盘文件${r.backup ? '（原配置已自动备份）' : '（注意：原配置备份失败，审计日志已记录）'}`
        : r && r.manual
          // 手动维护 + 选了「仅保存」：表单照常入库，磁盘配置**刻意不动**。
          // 只说"已保存"等于撒谎——要讲清"配置没改、以及怎么同步"。
          ? `已保存站点 ${name}：该站点为「手动维护」——表单改动已入库，配置文件未覆盖（如需同步到配置，请用配置区「按表单重新生成」）`
          : r && r.deployed === false
            ? `已保存站点 ${name}：当前为停用状态，配置已登记但未下发`
            : `已保存站点 ${name} 并下发配置`
    } else {
      msg = `已保存站点 ${name}（未接入 Web 服务器：仅登记，未下发）`
    }
    // ③ 新建态勾选了「保存后自动申请证书」：站点已落库（有 id），立即提交签发。
    //    self-signed 同步完成；ACME 走异步任务（certbot 后台跑），进度在任务中心，
    //    签发成功后由每日续期扫描接管。失败只 toast、绝不影响「站点已保存」——
    //    事后在编辑弹窗的证书区重试即可，这里不回滚、也不阻塞关弹窗。
    if (createdSite?.id && form.value.autoSsl !== '') {
      const mode = form.value.autoSsl
      try {
        const body: Record<string, unknown> = { domains, method: mode }
        if (mode === 'existing') {
          const v = existingCertFields(form.value)
          if (v.error) throw new Error(v.error)
          body.cert_id = v.cert_id
          body.fullchain = v.fullchain
          body.key = v.key
          body.cert_pem = v.cert_pem
          body.key_pem = v.key_pem
        }
        await api.post(API.sites.sslApply(createdSite.id), body)
        if (mode === 'existing') {
          // 私钥文本不留存在前端内存里：提交完成即清（下次打开弹窗也是空表单）
          form.value.keyPem = ''
          form.value.certPem = ''
        }
        msg += mode === 'http-01'
          ? '；ACME 签发任务已提交，任务中心看进度'
          : mode === 'self-signed'
            ? '；已签发面板自签证书'
            : '；已绑定已有证书'
      } catch (e) {
        toast(`已保存站点；证书申请失败：${errorText(e)}（可在编辑时重试）`, 'err')
      }
    }
    // 成功提示走浮层 toast（脱离文档流）：写成页面级 notice 会把下方内容整体下推，
    //   每次保存页面都抖一下，观感不稳——这正是本次改 toast 的原因。
    onSaved(msg)
  }

  /** 二选一后继续保存（「按表单重新生成」与「仅保存」两个动作按钮的落点）。 */
  async function resumeSave(regenerate: boolean) {
    saveAsk.value = false
    busy.value = true
    try {
      await commitSave(regenerate)
    } catch (e) {
      mapSaveError(e)
    } finally { busy.value = false }
  }

  /**
   * 渲染并下发站点配置（「保存站点」的第二步；受 webserver 能力门禁）。
   *
   * 与列表行「重载」的区别：重载只是让 nginx 重读**磁盘上已有的**配置，不会重新渲染；
   * 改了域名 / 类型 / WAF 后必须走这里才会生效。
   */
  async function deploy(name: string, domains: string[], regenerate = false) {
    // 响应字段供 commitSave 如实提示：
    // - manual（本站点处于「手动维护」，本次**未**重渲染/下发）
    // - regenerated/backup（本次选了「按表单重新生成」：已覆盖手写配置 + 备份路径，可 null）
    return api.post<{ deployed?: boolean; manual?: boolean; regenerated?: boolean; backup?: string | null }>(
      API.sites.apply(),
      applyBody(form.value, { name, domains, regenerate, includeCustomConf: isOwner.value }),
    )
  }

  return { save, resumeSave, saveAskLead }
}
