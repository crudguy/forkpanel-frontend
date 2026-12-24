<script setup lang="ts">
/**
 * 站点「新建 / 编辑」弹窗（含 SSL 证书区与日志区）。
 *
 * 从 SitesView 拆出来的边界：
 * - **只做「一个站点」的事**：表单回填 / 校验 / 保存下发 / 站点日志，全部是自成一体的
 *   动作，触发点也都在弹窗内（配置原文归 SiteConfPanel，证书归 SiteSslSection）。
 * - **列表归父级**：批量操作、行内删除/重载、列显隐、检索都在 SitesView。
 * - 表单状态与后端对齐语义在 @/composables/useSiteForm；列治理在 useSiteColumns；
 *   能力 / 权限判定在 useSiteCaps（列表与弹窗共用同一份，避免两边各写一套后漂移）。
 *
 * 已拆出去的区块 / 浮层（彼此零耦合）：
 * - <SiteSslSection>    证书区 + 申请证书 + 根证书指引 + 删除确认（整块，含区块本体）
 * - <SiteSaveAskDialog> 手动维护站点的保存二选一
 * - <SiteConfPanel>     配置原文 / 历史版本与回滚
 *
 * ⚠️ **`section.sector` / `.adv` 内部不要拆**：它们的直接子元素靠父级 scoped 的 `>`
 *   选择器跨列（`grid-column: 1/-1`）。子组件的内部元素只带自己的 `data-v`，一旦把
 *   字段搬进子组件，那些规则会**静默全废**（vue-tsc / build / 单测全绿，只有量
 *   computed style 才看得见：`gridColumn` 从 `1 / -1` 变 `auto`）。
 *   ❌ 而且**别指望「把规则留在父级、靠 scoped 打到子组件根节点」**：实测 Vue 3.5
 *   不会给子组件根节点补父级的 data-v（`.ssl` 上只有它自己的 `data-v-823400de`），
 *   父级 `.modal-body .sector > .ssl` 永远命不中 ⇒ 证书区从跨两列缩成一列
 *   （948→465），而所有门禁全绿。跨列由 **SiteSslSection 自己的 `.ssl` 声明**。
 *
 * ⚠️ 保存二选一是**保存流程的一步**：「什么时候该问」的判断（实时 + 快照双取）必须
 *   留在本组件（它跟着 save() 走），弹窗本体才是 <SiteSaveAskDialog>。
 *
 * ⚠️ 表单初始化由本组件**自持**（`watch(() => props.open)`）：父级 openEdit 里调
 *   子组件方法是行不通的——DOM 更新是异步的，那一刻子组件还没挂载。
 */
import { ref, computed, nextTick, watch } from 'vue'
import { useModal } from '@/composables/useModal'
import { toast } from '@/composables/useToast'
import { api } from '@/api/client'
import { API } from '@/api/endpoints'
import {
  fmtDateTime,
  type Cert, type RenewSweep, type Site,
} from '@/api/types'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import InlineRemark from '@/components/InlineRemark.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import DirectoryPickerDialog from '@/components/DirectoryPickerDialog.vue'
import SiteConfPanel from '@/components/SiteConfPanel.vue'
import SiteSslSection from '@/components/SiteSslSection.vue'
import SiteSaveAskDialog from '@/components/SiteSaveAskDialog.vue'
import SiteLogDialog from '@/components/SiteLogDialog.vue'
import { useSiteCaps } from '@/composables/useSiteCaps'
import { useSiteDirPickers } from '@/composables/useSiteDirPickers'
import { useSiteWafTemplate } from '@/composables/useSiteWafTemplate'
import {
  APP_TEMPLATES, confSpecNow, emptyForm, formFromSite, useSiteForm,
} from '@/composables/useSiteForm'
import { useSiteDryRun } from '@/composables/useSiteDryRun'
import { useSiteSectionNav } from '@/composables/useSiteSectionNav'
import { useSiteSave } from '@/composables/useSiteSave'
import { useSiteLogs } from '@/composables/useSiteLogs'

const props = defineProps<{
  open: boolean
  /** 正在编辑的站点；null = 新建 */
  site: Site | null
  /** 全量证书（本组件按当前站点域名自行过滤） */
  certs: Cert[]
  /** 自动续期扫描状态（证书区展示「上次/下次扫描」） */
  sweep: RenewSweep
  /** 站点托管根目录（后端只读下发）：目录选择器的初始定位与边界说明 */
  siteRoot: string
}>()
const emit = defineEmits<{
  'update:open': [boolean]
  /** 需要父级刷新列表：`silent` 用于配置区这类不该闪 loading 的场合 */
  reload: [boolean]
  /** 归属不到本弹窗的错误（列表行触发的证书操作失败等）→ 父级页面级错误条 */
  'page-error': [string]
}>()

// 能力 / 权限：与列表共用 useSiteCaps，同一条规则只有一份
const {
  canManage, canSsl, webSupported, isCaddy, webName, caddyNoop,
  sslSupported, selfSignedSupported, sslReady, sslHint, isOwner,
} = useSiteCaps()

// 表单状态（含多路由行、应用模板）与后端对齐语义在 @/composables/useSiteForm。
// 传 `onFieldChanged` 让模板预填后本组件能撤掉该字段的红字——表单模块刻意不认识
// 「错误」这个概念，错误归弹窗管。
const {
  form, appTpl, curTpl, tplRuntimeMissing, runtimeDetectable,
  probeRuntime, resetTemplate, useTemplate, detectTemplateFromUpstreams, addRoute, removeRoute,
} = useSiteForm({ onFieldChanged: clearFieldErr })

/** 弹窗内的**非字段**错误（网络失败 / 服务端异常等，归属不到某个输入框）。 */
const formError = ref('')
/** 弹窗内的**字段级**错误：键 = 表单字段名，值 = 给用户看的中文说明。 */
const fieldErrs = ref<Record<string, string>>({})
/**
 * 错误序号：每次保存失败自增，用作错误条的 `:key`。
 * 元素因此被重建，「抖动」动画才能**重复播放**——否则同一文案下 v-if 恒为 true、
 * 元素不重建，动画只播一次，用户连点「保存」得不到任何新反馈。
 */
const errSeq = ref(0)
const busy = ref(false)

// 变更预演：只读影响面，表单一变即作废（见 useSiteDryRun）。
const {
  result: dryRun, busy: dryRunBusy, err: dryRunErr, preview: previewChanges,
} = useSiteDryRun({ form, isOwner: () => isOwner.value, body: () => modalBody.value })

/** 子组件（配置区）请求递增错误序号（错误条重建 → 抖动动画重播）。 */
function bumpErr() { errSeq.value++ }

/** 当前编辑的站点（null = 新建）。由 initForm 从 props.site 取值。 */
const editing = ref<Site | null>(null)

/**
 * 打开弹窗时按「编辑 / 新建」初始化表单。
 *
 * ⚠️ 必须由本组件 watch `open` 自持，不能由父级调用：DOM 更新是异步的，父级
 * openEdit 里调子组件方法时它还没挂载（SiteConfPanel 已踩过一次）。
 */
function initForm(s: Site | null) {
  editing.value = s
  // 清掉上一次遗留的报错：否则上次保存失败的红条会在重新打开弹窗时**立即**出现，
  // 让人误以为这次什么都还没提交就已经出错了。
  formError.value = ''
  fieldErrs.value = {}
  saveAsk.value = false
  void loadWafTpls()
  if (!s) {
    form.value = emptyForm()
    resetTemplate()
    void probeRuntime()
    return
  }
  form.value = formFromSite(s)
  // 反推模板选中态：后端是 3000/8080/8000/5000 就点亮对应 chip（仅供辨识，不改数据）
  resetTemplate()
  detectTemplateFromUpstreams()
  void probeRuntime()
  // 表单规格基线：保存时据此判断「本次是否改了影响配置的字段」（手动维护站点要弹二选一）。
  confSpecBase.value = confSpecNow(form.value)
}

watch(() => props.open, (v) => { if (v) initForm(props.site); else closeView() })

// 自动续期扫描状态摘要：供编辑弹窗内 SSL 区展示"上次/下次扫描"
function sweepSummary(): string {
  const s = props.sweep
  if (!s.last_at) return '尚未运行 · 每日约 04:05 自动扫描'
  const fmt = (t: number) => fmtDateTime(t)
  const queued = s.last_queued > 0 ? ` · 上次入队 ${s.last_queued} 张` : ''
  return `上次 ${fmt(s.last_at)} · 下次约 ${fmt(s.next_at)}${queued}`
}
// ── 新建 / 编辑弹窗 ──
// 目录选择器（站点根目录 + 路由级）：状态与回调在 useSiteDirPickers。
const { pickerOpen, routePickerIdx, routePickerOpen, openRootPicker, onPickRoot,
  openRouteRootPicker, onPickRouteRoot } = useSiteDirPickers(form)
// WAF 策略模板（选择器在 WAF 标题行）：打开弹窗拉列表，选中即预填表单字段。
const { wafTpls, loadWafTpls, pickWafTpl } = useSiteWafTemplate({ form, onFieldChanged: clearFieldErr })
// 站点编辑弹窗统一行为：Esc 关闭 + 焦点陷阱（审计 U1）
const modalBox = ref<HTMLElement | null>(null)
// 编辑弹窗全屏 + 左侧分段导航（2026-10-11，B 方案）：导航 rail 平滑滚动到对应分区，
// 滚动时高亮当前分区；打开弹窗时复位到顶部与首个分区。
const modalBody = ref<HTMLElement | null>(null)
// 分区导航（点按滚动 / 滚动高亮 / 错误红点）：段清单与字段映射见 useSiteSectionNav。
const { activeSec, secErrs, scrollToSec, onBodyScroll, navSections } = useSiteSectionNav({
  open: () => props.open,
  body: modalBody,
  fieldErrs,
})
// 统一关闭出口（离场动画 + 焦点返还）：X / 点遮罩 / 取消按钮 / Esc 都走它
const { close: modalClose } = useModal(() => props.open, modalBox, closeModal)
/** 对象说明（备注，022）：便签式内联保存，独立于大表单——保存站点要走 nginx
 *  校验与下发，一句备注不该拖住整张表单。仅编辑已有站点时可用（新建尚无 id）。 */
async function saveRemark(v: string) {
  if (!editing.value) return
  await api.patch(API.sites.remark(editing.value.id), { remark: v })
  form.value.remark = v
  editing.value.remark = v
}
function closeModal() {
  emit('update:open', false); editing.value = null
  // 关闭即清理：下次打开弹窗一定是干净的，不会"什么都还没提交就顶着上次的红条"。
  formError.value = ''; fieldErrs.value = {}
}
/** 用户一改动该字段就撤掉它的红字提示：问题正在被修，不该继续吓人。 */
function clearFieldErr(key: string) {
  if (fieldErrs.value[key]) delete fieldErrs.value[key]
}
/**
 * 把出问题的字段滚进视野。用 `nearest`——**已在视野内则纹丝不动**，
 * 只有真的看不见时才最小幅度滚动，避免"错误一出现页面就跳"。
 */
function revealField(key: string) {
  nextTick(() => {
    modalBox.value?.querySelector<HTMLElement>(`[data-f="${key}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  })
}
// 配置区（SiteConfPanel）本次会话的实时状态 + 保存二选一的状态。
// 这些 ref 由视图持有：`formError` / `busy` 与证书区、日志清空共用，
// 搬进 composable 会制造两份需要同步的真相。
const confManual = ref(false)
const confStale = ref(false)
/** 保存二选一弹窗：手动维护站点 + 表单改动了影响配置的字段（或已未同步） */
const saveAsk = ref(false)
/** 表单规格基线（打开弹窗时快照）：判断「本次编辑是否改了影响配置的字段」 */
const confSpecBase = ref('')

// 保存链路（逐字段校验 / 手动维护二选一 / 落库 + 下发 / 错误落点）全部在
// useSiteSave 里；成功后的关弹窗 + 通知父级 + toast 由视图提供——那三件事
// 只有视图知道（弹窗开没开、父级是谁、提示走哪）。
const { save, resumeSave, saveAskLead } = useSiteSave({
  form, editing, busy, formError, fieldErrs, errSeq,
  saveAsk, confManual, confStale, confSpecBase,
  webSupported, isOwner, revealField,
  onSaved: (msg) => { closeModal(); emit('reload', false); toast(msg) },
})

// 站点日志：查看 / 清空。清空失败必须落 formError（弹窗内可见），
// 不能写页面级 error——那行提示会被遮罩盖住。
const { clearAsk, viewKind, viewLog, closeView, clearLog, cancelClear, confirmClear } = useSiteLogs({
  editing, busy, formError, errSeq,
})

// ── SSL：证书区已抽成 <SiteSslSection> ──
// 那一段自带 5 个动作 / 3 条写接口，且**触发点全在块内**——它只需要知道「作用在
// 哪个站点」「还能不能写」，不需要知道表单长什么样。留下的是本组件**独有**的两件事：
// ① 错误落点（弹窗开着写弹窗，否则交回页面级——只有本组件知道 `open`）；
// ② 忙碌态（申请证书会占用宿主的 busy，底部保存按钮一并置灰）。
// ⚠️ 列表行「证书」按钮**不再**穿透本组件转发：SitesView 自己挂了一份 `site=null` 的
//   证书区实例（区块不渲染，只留浮层）。此前那个 `defineExpose({ applySsl })` 两跳
//   都只是为了「找一块弹窗没开时不在场的组件」——正是上一轮浮层消失事故的温床。

/** 证书区的错误落点：只有本组件知道弹窗开没开。 */
function onSslError(msg: string) {
  if (props.open) { formError.value = msg; errSeq.value++ }
  else emit('page-error', msg)
}
/** 能力未接入属提示而非报错：走中性 toast（toast 是浮层，恒在遮罩之上）。 */
function onSslNotice(msg: string) { toast(msg, 'info') }
</script>

<template>
  <!-- ⚠️ 多个根元素**平级**：签发弹窗 / CA 指引 / 保存二选一都是浮层，绝不能嵌进
       主弹窗的 v-if 块内部（那样主弹窗一关它们就随宿主一起消失，且编译与类型检查
       全绿，只有运行时「点了没反应」）。三者的本体已各自拆成组件，见文件末尾。 -->

  <!-- 新建 / 编辑弹窗 -->
  <Teleport to="body">
  <div v-if="open" class="mask" @click.self="modalClose">
    <div ref="modalBox" class="modal wide site-modal" role="dialog" aria-modal="true">
      <!-- 标题行（公共 .modal-head，吸顶）里顺带承载通用错误条：只放**归属不到具体
           输入框**的错误。字段级错误各自挂在对应输入框旁（靠各 label 的 data-f 定位），
           不在这里重复——此前所有错误一律压在弹窗最底部，用户在中部滚动时点保存根本
           看不到，只能反复点。
           ⚠️ 错误条放在 head **内部**而不是做成另一个 sticky 元素：两个 sticky 都贴顶
           会互相盖住；放进同一容器则整体吸顶，也不需要估算 head 高度的魔法数字。
           `:key` 绑 errSeq：连点保存时元素重建，抖动动画得以重播，不会"点了没反应"。 -->
      <div class="modal-head">
        <h3 class="modal-title">{{ editing ? '编辑站点' : '新建站点' }}</h3>
        <button class="modal-close" type="button" aria-label="关闭" @click="modalClose">
          <Icon name="close" :size="16" />
        </button>
        <p v-if="formError" :key="'fe' + errSeq" class="err-bar form-msg" role="alert">
          <Icon name="alert" :size="15" class="ic" /><span>{{ formError }}</span>
        </p>
      </div>
    <div class="modal-mid">
      <nav class="nav-rail" aria-label="编辑分区">
        <button v-for="s in navSections" :key="s.id" type="button" class="nav-item"
          :class="{ active: activeSec === s.id, 'has-err': secErrs[s.id] }"
          :title="secErrs[s.id] ? '该分区内有字段未填对' : s.label"
          @click="scrollToSec(s.id)">{{ s.label }}<i v-if="secErrs[s.id]" class="nav-dot" aria-hidden="true" /></button>
      </nav>
      <div ref="modalBody" class="modal-body" @scroll="onBodyScroll">
      <!-- 未接入底座时：站点仍可登记，但配置下发不了。如实说明，不装作能开 -->
      <div v-if="!webSupported" class="hint-note is-warn">
        <Icon name="alert" :size="15" class="ic" />
        <span>未接入 Web 服务器：<b>只能保存站点登记信息，无法下发配置</b>；
          下方的类型 / 反代 / PHP / WAF 也需底座才能生效。</span>
      </div>
      <section class="sector" id="sec-basic">
        <h4 class="sector-h">基础信息</h4>
      <label class="blk" :class="{ 'has-err': fieldErrs.name }" data-f="name"
        title="站点标识，用作配置文件名与默认目录；仅小写字母、数字、连字符（如 my-site）">名称
        <input v-model="form.name" placeholder="my-site" :aria-invalid="!!fieldErrs.name"
          @input="clearFieldErr('name')" />
        <span v-if="fieldErrs.name" :key="'name' + errSeq" class="field-err">{{ fieldErrs.name }}</span>
      </label>
      <label class="blk"
        title="单路由=整站一种处理方式；多路由=按 URL 前缀分派到不同后端或目录">类型
        <select v-model="form.kind" :disabled="!webSupported">
          <option value="static">静态</option>
          <option value="proxy">反向代理 / 负载均衡</option>
          <option value="php">PHP (php-fpm)</option>
          <option value="redirect">整站重定向</option>
          <option value="routed">多路由（按前缀分派）</option>
        </select>
      </label>
      <label class="blk" :class="{ 'has-err': fieldErrs.domains }" data-f="domains"
        title="可填多个，逗号分隔；须解析到本机 IP，否则 HTTPS 证书申请可能失败">域名（逗号分隔）
        <input v-model="form.domains" placeholder="example.com, www.example.com"
          :aria-invalid="!!fieldErrs.domains" @input="clearFieldErr('domains')" />
        <span v-if="fieldErrs.domains" :key="'domains' + errSeq" class="field-err">{{ fieldErrs.domains }}</span>
      </label>
      <label class="blk full" :class="{ 'has-err': fieldErrs.root }" data-f="root"
        title="站点文件的物理目录；留空则用站点名，且必须位于站点根目录内（防路径穿越）">根目录
        <div class="dir-row">
          <input v-model="form.root" placeholder="留空则用站点名" :aria-invalid="!!fieldErrs.root"
            @input="clearFieldErr('root')" />
          <button type="button" class="btn-ghost btn-sm" @click="openRootPicker">
            <Icon name="folder" :size="13" /> 浏览…
          </button>
        </div>
        <!-- 硬约束「必须落在站点根目录内」此前只写在 title 里——用户填错只能等后端 50001。
             后端下发了 siteRoot 就常驻展示边界（旧后端无此端点时不显示）。
             边界只在这里说一次：label 文本与 title 不再重复「须落在其中」。 -->
        <span v-if="siteRoot" class="root-hint dim tiny">站点根目录：<code class="mono">{{ siteRoot }}</code></span>
        <span v-if="fieldErrs.root" :key="'root' + errSeq" class="field-err">{{ fieldErrs.root }}</span>
      </label>
      <!-- 对象说明（备注，022）：便签式内联编辑，独立于大表单保存——保存站点要走
           nginx 校验与下发，一句备注不该拖住整张表单。新建时暂无 id，不渲染。 -->
      <div v-if="editing" class="blk full">
        <span class="remark-lb">备注（这台站点干嘛的）</span>
        <InlineRemark :model-value="form.remark" :editable="canManage"
          :saver="saveRemark" placeholder="如：客户的官网，PHP 版本锁 7.4 不能动" />
      </div>
      <!-- 应用模板：Node / Java / Python / .NET 在 nginx 这一层接入方式完全相同
           （都是 proxy_pass 到本机端口），差异只在运行时与启动命令——故做成预填
           模板，而不是给 SiteKind 加 4 个产出同一份配置的变体。
           再点同一个 chip 可取消选择；手改过「后端」后切模板不会覆盖你填的内容。 -->
      <!-- 「启用」是站点级全局属性，此前排在弹窗最底部（Nginx 原文编辑器之后）、
           不属于任何导航分区——要滚过整份配置才找得到，rail 上也没有入口。 -->
      <label class="chk-row full">
        <input type="checkbox" v-model="form.enabled" />
        <span>启用（纳入 Web 服务器配置）</span>
      </label>
      <div class="hint-note" :class="{ 'is-warn': !!editing }">
        <Icon name="info" :size="15" class="ic" />
        <span>{{ editing
          ? '保存后立即生效：取消勾选会移除该站点配置，站点随即停止对外服务；重新勾选则按当前设置重新下发。'
          : '保存即生效：站点会立即对外服务。取消勾选则只登记站点、不下发配置。' }}</span>
      </div>
      </section>
      <section class="sector" id="sec-routing">
        <h4 class="sector-h">路由与后端</h4>
      <div v-if="form.kind === 'proxy'" class="tpl-row">
        <span class="tpl-label">应用模板</span>
        <button v-for="t in APP_TEMPLATES" :key="t.key" type="button" class="tpl-chip"
          :class="{ 'is-on': appTpl === t.key, 'is-warn': appTpl === t.key && tplRuntimeMissing }"
          :disabled="!webSupported" :title="`默认端口 ${t.port}｜启动命令 ${t.startCmd}`"
          @click="useTemplate(t)">{{ t.label }}<em>:{{ t.port }}</em></button>
      </div>
      <p v-if="form.kind === 'proxy' && curTpl" class="hint-note tpl-note">
        <Icon name="info" :size="14" class="ic" />
        <span>启动命令 <b>{{ curTpl.startCmd }}</b>（{{ curTpl.typical }}）<template
          v-if="curTpl.runtimePkg && runtimeDetectable">；系统包 <b :class="{ 'is-warn': tplRuntimeMissing }">{{
          curTpl.runtimePkg }}{{ tplRuntimeMissing ? ' 未装，可到「软件」页安装' : ' 已装' }}</b></template>。
          模板只预填转发目标，<b>不会创建应用进程</b>——进程请到「服务」页托管，或用「容器」页运行。</span>
      </p>
      <label v-if="form.kind === 'proxy'" class="blk full" :class="{ 'has-err': fieldErrs.upstreams }" data-f="upstreams"
        title="上游服务地址，逗号分隔可负载均衡；格式 http://127.0.0.1:3000">后端（逗号分隔）
        <input v-model="form.upstreams" :disabled="!webSupported" :aria-invalid="!!fieldErrs.upstreams"
          placeholder="http://127.0.0.1:3000, http://127.0.0.1:3001" @input="clearFieldErr('upstreams')" />
        <span v-if="fieldErrs.upstreams" :key="'upstreams' + errSeq" class="field-err">{{ fieldErrs.upstreams }}</span>
      </label>
      <label v-if="form.kind === 'php'" class="blk full" :class="{ 'has-err': fieldErrs.fpm }" data-f="fpm"
        title="PHP-FPM 监听地址；unix:/run/php/php8.2-fpm.sock 或 127.0.0.1:9000">php-fpm
        <input v-model="form.fpm" :disabled="!webSupported" :aria-invalid="!!fieldErrs.fpm"
          placeholder="unix:/run/php/php8.2-fpm.sock 或 127.0.0.1:9000" @input="clearFieldErr('fpm')" />
        <span v-if="fieldErrs.fpm" :key="'fpm' + errSeq" class="field-err">{{ fieldErrs.fpm }}</span>
      </label>
      <!-- SPA history 路由回退：仅 static 类型有意义。开启后 nginx 用
           `try_files $uri $uri/ /index.html` 兜底，配合前端 history 模式单页应用。
           对反代 / PHP / 重定向类型无意义，故仅 static 时显示。
           说明文案刻意常显（而非勾选后才出现）：这个开关的**取舍**要在做决定前
           就看到——默认关闭，用户需要知道"我这是什么站点、该不该开"。 -->
      <label v-if="form.kind === 'static'" class="chk-row"
        title="history 模式单页应用（Vue/React Router）才需要；hash 模式（#/xxx）用不到">
        <input type="checkbox" v-model="form.spa" :disabled="!webSupported" />
        <span>SPA 回退（history 路由兜底到 index.html）<HintTip
          :text="'未命中的路径交给 /index.html（200），深链与刷新才不会 404。\nhash 路由（#/xxx）用不到；多页站点别开——拼错的 URL 也会变 200。\n根目录须有 index.html。'"
          label="SPA 回退说明" /></span>
      </label>
      <!-- 整站重定向：仅 redirect 类型有意义。目标须 http(s):// 开头（后端校验），
           状态码限 301/302/307/308；$request_uri 自动追加，无需手填路径。 -->
      <template v-if="form.kind === 'redirect'">
        <label class="blk full" :class="{ 'has-err': fieldErrs.redirectTarget }" data-f="redirectTarget"
          title="访问该站点时跳转到的目标 URL，须以 http(s):// 开头">重定向目标 URL
          <input v-model="form.redirectTarget" :disabled="!webSupported" :aria-invalid="!!fieldErrs.redirectTarget"
            placeholder="https://example.com" @input="clearFieldErr('redirectTarget')" />
          <span v-if="fieldErrs.redirectTarget" :key="'rt' + errSeq" class="field-err">{{ fieldErrs.redirectTarget }}</span>
        </label>
        <label class="blk" :class="{ 'has-err': fieldErrs.redirectCode }" data-f="redirectCode"
          title="301/308 永久（可被缓存）；302/307 临时（保留请求方法）">状态码
          <select v-model.number="form.redirectCode" :disabled="!webSupported" @change="clearFieldErr('redirectCode')">
            <option :value="301">301 永久</option>
            <option :value="302">302 临时</option>
            <option :value="307">307 临时（保留方法）</option>
            <option :value="308">308 永久（保留方法）</option>
          </select>
          <span v-if="fieldErrs.redirectCode" :key="'rc' + errSeq" class="field-err">{{ fieldErrs.redirectCode }}</span>
        </label>
      </template>

      <!-- 多路由：一个站点内按 URL 前缀分派。渲染为多条 `location ^~ <前缀>`——
           用 ^~（而非正则）是刻意的：前缀一旦 ^~ 就永不再走正则，于是「用户写的
           前缀」与「deny/WAF 的正则规则」的优先级变得确定，不取决于书写顺序。 -->
      <div v-if="form.kind === 'routed'" class="routes" data-f="routes" :class="{ 'has-err': fieldErrs.routes }">
        <div class="routes-head">
          <span class="routes-title">路由表<HintTip
            text="按前缀长度降序匹配；必须有一条 / 兜底。\n典型用法：/ 静态（SPA）+ /api 反代到后端。\n静态路由可单独指定根目录；PHP 路由填入口脚本（如 /public/index.php），整个前缀交给框架自己路由。"
            label="路由表说明" /></span>
          <button type="button" class="btn-ghost btn-sm" @click="addRoute()">
            <Icon name="plus" :size="13" /> 添加路由
          </button>
        </div>
        <div v-for="(r, i) in form.routes" :key="i" class="route-row">
          <input v-model="r.prefix" class="rt-prefix" placeholder="/api" :aria-label="`第 ${i + 1} 条路由的前缀`" />
          <select v-model="r.kind" class="rt-kind" :aria-label="`第 ${i + 1} 条路由的类型`">
            <option value="static">静态</option>
            <option value="proxy">反向代理</option>
            <option value="php">PHP</option>
          </select>
          <input v-if="r.kind === 'proxy'" v-model="r.upstreams" class="rt-target"
            placeholder="http://127.0.0.1:3000" :aria-label="`第 ${i + 1} 条路由的后端`" />
          <input v-else-if="r.kind === 'php'" v-model="r.fpm" class="rt-target"
            placeholder="unix:/run/php/php8.2-fpm.sock" :aria-label="`第 ${i + 1} 条路由的 php-fpm`" />
          <template v-else-if="r.kind === 'static'">
            <label class="rt-root" :title="'留空则用站点根目录；填了则这条静态路由从它自己的目录读文件'">
              <input v-model="r.root" class="rt-target" placeholder="留空=站点根目录"
                :aria-label="`第 ${i + 1} 条路由的根目录`" />
              <button type="button" class="btn-ghost btn-sm rt-dir" :disabled="!canManage"
                @click="openRouteRootPicker(i)" :aria-label="`浏览第 ${i + 1} 条路由的根目录`">
                <Icon name="folder" :size="13" /> 目录
              </button>
            </label>
            <label class="rt-spa" :title="'未命中文件时回退到 /index.html（history 路由单页应用）'">
              <input type="checkbox" v-model="r.spa" /> SPA
            </label>
          </template>
          <input v-if="r.kind === 'php'" v-model="r.frontController" class="rt-target"
            placeholder="/public/index.php" :disabled="!webSupported"
            :title="isCaddy ? 'Caddy 下会把整个前缀 rewrite 到该入口脚本（front controller）' : ''"
            :aria-label="`第 ${i + 1} 条路由的入口脚本`" />
          <button type="button" class="btn-ghost btn-sm rt-del" aria-label="删除该路由" title="删除该路由"
            :disabled="form.routes.length <= 1" @click="removeRoute(i)">
            <Icon name="trash" :size="13" />
          </button>
        </div>
        <p class="field-err" v-if="fieldErrs.routes">{{ fieldErrs.routes }}</p>
      </div>

      <!-- WAF：站点配置的一部分，与其它字段**同一次下发**，故同处一个表单 -->
      </section>
      <section class="sector" id="sec-secure">
        <h4 class="sector-h">安全与高级</h4>
      <div class="waf-head">
        <label class="waf-on" title="在被管理站点前生成拦截规则；规则集由系统内置，此处只能选档位与数值">
          <input type="checkbox" v-model="form.wafOn" :disabled="!webSupported" /> 启用 WAF
        </label>
        <select v-if="wafTpls.length" class="waf-tpl" :value="0" :disabled="!webSupported" @change="pickWafTpl"
          aria-label="套用 WAF 策略模板" title="套用策略模板：覆盖档位、限速、连接数、方法白名单、路径限速、空闲超时与 IP 名单并开启 WAF（不含观察模式）">
          <option :value="0">套用策略模板…</option>
          <option v-for="t in wafTpls" :key="t.id" :value="t.id">{{ t.name }}</option>
        </select>
        <RouterLink v-if="editing" class="waf-goto" :to="{ path: '/waf', query: { site: editing.name } }"
          title="到 WAF 页细调方法白名单、路径限速与空闲超时">在 WAF 页统一配置</RouterLink>
      </div>
      <div class="waf">
        <template v-if="form.wafOn">
          <label :class="{ 'has-err': fieldErrs.wafProfile }" data-f="wafProfile"
            title="内置规则集档位：基础覆盖常见注入/穿越；严格额外拦截空 UA 与非常见方法（误杀率更高）">档位
            <select v-model="form.wafProfile" :disabled="!webSupported" @change="clearFieldErr('wafProfile')">
              <option value="basic">基础（SQLi / XSS / 穿越 / 敏感文件 / 恶意 UA）</option>
              <option value="strict">严格（+ 空 UA、非白名单方法，误杀率更高）</option>
            </select>
            <span v-if="fieldErrs.wafProfile" :key="'wp' + errSeq" class="field-err">{{ fieldErrs.wafProfile }}</span>
          </label>
          <label :class="{ 'has-err': fieldErrs.wafRate, 'is-dim': isCaddy }" data-f="wafRate"
            :title="isCaddy ? caddyNoop.rate : '单客户端每秒最大请求数；0 = 不限速'">CC 限速（次/秒，0 = 不限）
            <input v-model.number="form.wafRate" type="number" min="0" max="1000" :disabled="!webSupported || isCaddy"
              :aria-invalid="!!fieldErrs.wafRate" @input="clearFieldErr('wafRate')" />
            <span v-if="fieldErrs.wafRate" :key="'wr' + errSeq" class="field-err">{{ fieldErrs.wafRate }}</span>
          </label>
          <label :title="isCaddy ? caddyNoop.rate : (form.wafRate > 0 ? '0 = 由后端按 rate×2 计算' : '需先启用限速，否则后端会拒绝')"
            :class="{ 'has-err': fieldErrs.wafBurst, 'is-dim': isCaddy }" data-f="wafBurst">
            突发桶（0 = 自动）
            <input v-model.number="form.wafBurst" type="number" min="0" max="10000"
              :disabled="!webSupported || !form.wafRate || isCaddy" :aria-invalid="!!fieldErrs.wafBurst"
              @input="clearFieldErr('wafBurst')" />
            <span v-if="fieldErrs.wafBurst" :key="'wb' + errSeq" class="field-err">{{ fieldErrs.wafBurst }}</span>
          </label>
          <!-- 并发连接数与限速正交：不限速时也生效，故不置灰于 wafRate。 -->
          <label :class="{ 'has-err': fieldErrs.wafConnMax, 'is-dim': isCaddy }" data-f="wafConnMax"
            :title="isCaddy ? caddyNoop.connMax : '单客户端同时存活的连接数上限；0 = 不限。防慢连接/长轮询挤占'">并发连接数（0 = 不限）
            <input v-model.number="form.wafConnMax" type="number" min="0" max="10000"
              :disabled="!webSupported || isCaddy" :aria-invalid="!!fieldErrs.wafConnMax"
              @input="clearFieldErr('wafConnMax')" />
            <span v-if="fieldErrs.wafConnMax" :key="'wc' + errSeq" class="field-err">{{ fieldErrs.wafConnMax }}</span>
          </label>
          <!-- 观察模式：命中只记日志、不返回 403。必须先看日志再决定开不开拦截，
               否则一条误杀规则上线即打挂业务。仅约束 WAF 关键词/UA/方法类规则，
               敏感文件与 IP 名单/限速不受影响（属硬性硬化底线）。 -->
          <label class="inline" data-f="wafObserve"
            :title="isCaddy ? caddyNoop.observe : '命中只记入威胁日志、不返回 403。仅影响 WAF 关键词/UA/方法类规则；敏感文件与备份路径拦截、IP 名单、限速与并发限制仍照常生效'">
            <input type="checkbox" v-model="form.wafObserve" :disabled="!webSupported || isCaddy" />
            观察模式（只记日志，不拦截）
          </label>
        </template>
        <!-- IP 名单与 WAF 开关相互独立：必须留在 v-if="form.wafOn" 之外，
             否则未开启 WAF 的站点将无法配置访问控制。 -->
        <label class="blk full adv-row waf-ip" title="单 IP 或 CIDR（IPv4），逗号/空格分隔。白名单非空即只放行名单内、其余拒绝">
          IP 白名单（allow）
          <textarea v-model="form.ipAllow" class="mono adv-text" rows="2" spellcheck="false"
            :disabled="!!form.ipDeny.trim()" placeholder="192.168.1.10, 10.0.0.0/24"></textarea>
        </label>
        <label class="blk full adv-row waf-ip" :class="{ 'is-dim': !!form.ipAllow.trim() }"
          title="单 IP 或 CIDR（IPv4）。白名单非空时被忽略">
          IP 黑名单（deny）
          <textarea v-model="form.ipDeny" class="mono adv-text" rows="2" spellcheck="false"
            :disabled="!!form.ipAllow.trim()" placeholder="1.2.3.4, 5.6.7.0/24"></textarea>
        </label>
        <p class="hint-note adv-note waf-ip" v-if="form.ipAllow.trim()">
          <Icon name="info" :size="14" class="ic" />
          <span>已启用白名单：黑名单被忽略（白名单优先，名单外全部拒绝）。</span>
        </p>
        <p class="hint-note adv-note waf-ip" v-if="form.wafOn && (form.wafMethods.length || form.wafUriRules.length || form.wafConnIdle)">
          <Icon name="info" :size="14" class="ic" />
          <span>已带方法白名单 {{ form.wafMethods.length }} 项 / 路径限速 {{ form.wafUriRules.length }} 条 / 空闲超时 {{ form.wafConnIdle || '不覆盖' }}，随「保存并应用」一并下发（细项在 WAF 页调整）。</span>
        </p>
      </div>
      <!-- caddy：WAF **规则集档位生效、限速不生效**（标准版无 rate_limit 指令，
           需第三方模块）。如实写明，否则用户会以为填了就在防 CC。 -->
      <p v-if="isCaddy && form.wafOn" class="hint-note is-warn">
        <Icon name="info" :size="14" class="ic" />
        <span>当前 Web 服务器为 Caddy：<b>规则集档位生效、限速不生效</b>——标准 Caddy 无 rate_limit 指令。</span>
      </p>

      <!-- 自定义配置片段（019）：原始 nginx 文本，插在主 server 块尾部（所有
           location 之后）。属**托管态**——随「保存并应用」重新渲染下发（与
           「手动维护」互补：那个是整文件被接管、这个是被渲染进去的片段）。
           仅 owner 可改（写坏≈root 级事故，后端 403 / 64KiB 双护栏），其他人只读。 -->
      <div class="cc">
        <div class="cc-head">
          <span class="cc-title"><Icon name="edit" :size="14" /> 自定义配置片段<HintTip
            text="插入在配置尾部，随「保存并应用」重新渲染下发；下发前经配置校验——写错不会上线。留空 = 不使用。"
            label="自定义配置片段说明" /></span>
          <span v-if="!isOwner" class="dim tiny">仅 owner 可编辑</span>
        </div>
        <textarea v-model="form.customConf" class="mono cc-text" rows="5" spellcheck="false"
          :readonly="!canManage || !isOwner" :disabled="!webSupported"
          :aria-invalid="!!fieldErrs.customConf" data-f="customConf"
          :placeholder="isCaddy ? '例如：header X-Foo bar' : '例如：location /static/ { expires 7d; }'"></textarea>
        <span v-if="fieldErrs.customConf" :key="'cc' + errSeq" class="field-err">{{ fieldErrs.customConf }}</span>
        <p v-if="isCaddy" class="hint-note cc-note is-warn">
          <Icon name="info" :size="14" class="ic" />
          <span>当前 Web 服务器为 Caddy：请填 <b>Caddyfile 原生语法</b>（如 header / @matcher / handle），不是 nginx 语法；写错会被校验拦下、不会上线。</span>
        </p>
      </div>

      <!-- 高级配置（020）：www 跳转 / TLS 强化 / 伪静态。
           三类都是「字段固定、极易写错、出错后果严重」——手写 `if ($host …)` 有陷阱、
           ssl_ciphers 抄错会让老客户端连不上、rewrite 是新手最大的坑，故做成表单
           由渲染器产出。TLS 项仅在站点已有证书时才会写进配置（前端如实说明）。 -->
      <div class="adv adv-tls">
        <div class="adv-head">
          <span class="adv-title"><Icon name="shield" :size="14" /> 高级配置<HintTip
            text="TLS 与 HSTS 仅在站点已有证书时才会写进配置；www 跳转与伪静态随「保存并应用」重新渲染。"
            label="高级配置说明" /></span>
        </div>
        <label class="blk adv-row" title="只对主域名生效：子域不会被一起改写">
          www 跳转
          <select v-model="form.wwwRedirect">
            <option value="off">不处理</option>
            <option value="to_www">裸域 → www（example.com → www.example.com）</option>
            <option value="to_bare">www → 裸域（www.example.com → example.com）</option>
          </select>
        </label>
        <label class="blk adv-row"
          :title="isCaddy ? '允许的 TLS 协议版本（Caddy 最低只支持 TLSv1.2，更低的档位会如实回落）；加密算法由「加密套件档位」单独控制' : '允许的 TLS 协议版本（ssl_protocols）：下限及以上启用；加密算法由「加密套件档位」单独控制'">
          TLS 版本下限
          <select v-model="form.tlsMin">
            <option value="TLSv1" :disabled="isCaddy">TLSv1（最老客户端，不安全{{ isCaddy ? '，Caddy 不支持' : '' }}）</option>
            <option value="TLSv1.1" :disabled="isCaddy">TLSv1.1{{ isCaddy ? '（Caddy 不支持）' : '' }}</option>
            <option value="TLSv1.2">TLSv1.2（推荐）</option>
            <option value="TLSv1.3">TLSv1.3（仅新客户端）</option>
          </select>
        </label>
        <label class="blk adv-row"
          title="TLSv1.2 及以下的加密算法套件（ssl_ciphers）：档位越高越安全、老客户端越可能连不上；协议版本由「TLS 版本下限」控制，TLSv1.3 套件由协议自行协商">
          加密套件档位
          <select v-model="form.tlsProfile" :disabled="!webSupported">
            <option value="compat">兼容（老客户端，含弱套件）</option>
            <option value="modern">现代（默认）</option>
            <option value="strict">严格（仅前向保密套件）</option>
          </select>
        </label>
        <label class="chk-row adv-chk" title="开启后浏览器在 max-age 内强制 HTTPS；期间服务端无法撤回（浏览器不再发明文请求，撤掉响应头也传达不到）">
          <input type="checkbox" v-model="form.hsts" />
          <span>启用 HSTS（浏览器强制 HTTPS，不可撤回）</span>
        </label>
        <div v-if="form.hsts" class="hsts-sub">
          <label class="blk adv-row" title="默认 300 秒：先小步验证，确认无误再调大">
            有效期 max-age（秒）
            <input v-model.number="form.hstsMaxAge" type="number" min="0" max="63072000" />
          </label>
          <div class="hsts-chks">
            <label class="chk-row" title="一并约束所有子域：确认全部子域都支持 HTTPS 再开">
              <input type="checkbox" v-model="form.hstsSub" /> <span>含子域（includeSubDomains）</span>
            </label>
            <label class="chk-row" title="申请进浏览器内置列表，几乎不可逆">
              <input type="checkbox" v-model="form.hstsPreload" /> <span>加入 preload 列表</span>
            </label>
          </div>
          <p class="hint-note is-warn adv-warn">
            <Icon name="alert" :size="14" class="ic" />
            <span>HSTS 在 max-age 期间让浏览器强制走 HTTPS，且<b>服务端无法撤回</b>（浏览器不再发明文请求，撤掉响应头也传达不到）；先用 300 秒验证，确认全站可用 HTTPS 后再调大；preload 更要三思。</span>
          </p>
        </div>
        <template v-if="form.kind === 'php'">
          <label class="blk adv-row"
            title="预置模板替换默认的 try_files 兜底；不确定就选「无」">
            伪静态模板
            <select v-model="form.rewritePreset" :disabled="!webSupported">
              <option value="none">无</option>
              <option value="wordpress">WordPress</option>
              <option value="laravel">Laravel</option>
              <option value="thinkphp">ThinkPHP（PATH_INFO）</option>
              <option value="typecho">Typecho</option>
              <option value="discuz">Discuz</option>
              <option value="custom" :disabled="isCaddy">自定义…{{ isCaddy ? '（Caddy 不支持）' : '' }}</option>
            </select>
          </label>
          <label v-if="form.rewritePreset === 'custom'" class="blk full adv-row"
            title="原样进 location / 内；上限 64 KiB">
            自定义 rewrite（location / 内）
            <textarea v-model="form.rewriteCustom" class="mono adv-text" rows="4" spellcheck="false"
              :disabled="!webSupported || isCaddy" placeholder="try_files $uri $uri/ /index.php?$args;"></textarea>
          </label>
          <p v-if="isCaddy && form.rewritePreset === 'custom'" class="hint-note is-warn">
            <Icon name="info" :size="14" class="ic" />
            <span>标准 Caddy 不支持自定义 nginx rewrite 片段；请选一个预置模板。</span>
          </p>
        </template>
      </div>

      <!-- 访问控制 / 反代增强（021）：三类「字段固定、极易写错、后果严重」——
           IP 黑白名单顺序匹配、Basic Auth 口令落盘、多后端负载策略，皆由渲染器产出。 -->
      <div class="adv">
        <div class="adv-head">
          <span class="adv-title"><Icon name="key" :size="14" /> 访问控制与反代</span>
        </div>
        <!-- IP 名单已并入上方 WAF 区块：同一份访问控制配置不再分散两处 -->
        <!-- HTTP Basic Auth：口令不落库，仅设置时经 openssl 生成 apr1 摘要写入 htpasswd -->
        <label class="chk-row"
          title="开启后访问站点需输入用户名口令（口令不落库；Caddy 下生成 bcrypt 摘要、nginx 下生成 apr1）">
          <input type="checkbox" v-model="form.authBasic" :disabled="!webSupported" /> <span>启用 Basic Auth（HTTP 基础认证）</span>
        </label>
        <template v-if="form.authBasic">
          <label class="blk full adv-row" data-f="authUser" :class="{ 'has-err': fieldErrs.authUser }"
            title="Basic Auth 用户名（不能含冒号或空白）">
            用户名
            <input v-model="form.authUser" @input="clearFieldErr('authUser')" :disabled="!webSupported"
              :aria-invalid="!!fieldErrs.authUser" placeholder="admin" />
            <span v-if="fieldErrs.authUser" :key="'authUser' + errSeq" class="field-err">{{ fieldErrs.authUser }}</span>
          </label>
          <label class="blk full adv-row" data-f="authPass" :class="{ 'has-err': fieldErrs.authPass }"
            title="留空 = 保留现有口令（仅设置时生成摘要写盘，不落库、不回显）">
            口令{{ editing ? '（留空保留）' : '' }}
            <input type="password" v-model="form.authPass" autocomplete="new-password" @input="clearFieldErr('authPass')" :disabled="!webSupported"
              :aria-invalid="!!fieldErrs.authPass" placeholder="********" />
            <span v-if="fieldErrs.authPass" :key="'authPass' + errSeq" class="field-err">{{ fieldErrs.authPass }}</span>
          </label>
        </template>
        <!-- 反代增强：仅 proxy 类型有意义（单后端无 upstream 块、策略不生效） -->
        <template v-if="form.kind === 'proxy'">
          <label class="blk adv-row" title="多后端时的负载均衡策略">
            负载均衡策略
            <select v-model="form.lbPolicy" :disabled="!webSupported">
              <option value="least_conn">最小连接（默认）</option>
              <option value="ip_hash">按客户端 IP 哈希</option>
            </select>
          </label>
          <label class="blk adv-row" title="与上游建连超时（秒，1~3600）">
            建连超时（秒）
            <input v-model.number="form.proxyConnectTimeout" type="number" min="1" max="3600" :disabled="!webSupported" />
          </label>
          <label class="blk adv-row" title="向上游发送超时（秒，1~3600）">
            发送超时（秒）
            <input v-model.number="form.proxySendTimeout" type="number" min="1" max="3600" :disabled="!webSupported" />
          </label>
          <label class="blk adv-row" title="从上游读取超时（秒，1~3600）">
            读取超时（秒）
            <input v-model.number="form.proxyReadTimeout" type="number" min="1" max="3600" :disabled="!webSupported" />
          </label>
        </template>
      </div>

      </section>
      <section class="sector" id="sec-ops">
        <h4 class="sector-h">日志 · 证书 · 原文</h4>
      <!-- 站点日志（021）：独立 access/error 开关 + 级别 + 查看/下载/清空 -->
      <div class="adv">
        <div class="adv-head">
          <span class="adv-title"><Icon name="file" :size="14" /> 站点日志</span>
        </div>
        <div class="log-col">
          <label class="chk-row"
            title="开启后由面板指定路径记录本站访问日志，可查看/下载/清空">
            <input type="checkbox" v-model="form.logAccess" :disabled="!webSupported" /> <span>记录访问日志（access.log）</span>
          </label>
          <div class="log-actions" v-if="editing && form.logAccess">
            <button class="btn-ghost btn-sm" :disabled="busy" type="button" @click="viewLog('access')"><Icon name="file" :size="13" /> 查看访问日志</button>
            <button class="btn-ghost btn-sm" :disabled="busy" type="button" @click="clearLog('access')"><Icon name="trash" :size="13" /> 清空访问日志</button>
          </div>
        </div>
        <div class="log-col">
          <label class="chk-row"
            title="开启后由面板指定路径记录本站错误日志">
            <input type="checkbox" v-model="form.logError" :disabled="!webSupported" /> <span>记录错误日志（error.log）</span>
          </label>
          <label class="log-level" v-if="form.logError"
            title="错误日志级别：阈值 = 该级及以上，记录该级别及更严重的事件（默认 error 只记 error 及以上）">
            错误级别
            <select v-model="form.logErrorLevel" :disabled="!webSupported">
              <option value="debug">debug</option> <option value="info">info</option> <option value="notice">notice</option>
              <option value="warn">warn</option> <option value="error">error（默认）</option> <option value="crit">crit</option>
              <option value="alert">alert</option> <option value="emerg">emerg</option>
            </select>
          </label>
          <div class="log-actions" v-if="editing && form.logError">
            <button class="btn-ghost btn-sm" :disabled="busy" type="button" @click="viewLog('error')"><Icon name="file" :size="13" /> 查看错误日志</button>
            <button class="btn-ghost btn-sm" :disabled="busy" type="button" @click="clearLog('error')"><Icon name="trash" :size="13" /> 清空错误日志</button>
          </div>
        </div>
        <div class="log-confirm" v-if="clearAsk">
          <span>确定清空{{ clearAsk === 'access' ? '访问' : '错误' }}日志？将截断文件（保留并继续写入），不可恢复。</span>
          <button class="btn-ghost btn-sm" type="button" @click="cancelClear">取消</button>
          <button class="btn-danger btn-sm" type="button" :disabled="busy" @click="confirmClear">确认清空</button>
        </div>
        <p class="hint-note adv-note" v-if="!form.logAccess && !form.logError">
          <Icon name="info" :size="14" class="ic" />
          <span>未开启独立日志：站点沿用 Web 服务器全局日志（无法按站点查看/下载/清空）。</span>
        </p>
      </div>

      <!-- SSL 证书区（含「申请证书」浮层）已抽成 <SiteSslSection>。
           ⚠️ 它必须是 `<section.sector>` 的**直接子元素**（本行不缩进成 grid 的子项之一），
           而跨列 `grid-column: 1 / -1` 由 **SiteSslSection 自己的 `.ssl` 声明**——
           别再想靠父级 `.modal-body .sector > .ssl`：scoped 不给子组件根节点补父级
           data-v（实测），那条规则永远命不中。别在外面再包一层 div。 -->
      <SiteSslSection :site="editing" :certs="certs" :sweep="sweep"
        :busy="busy" :can-ssl="canSsl" :ssl-supported="sslSupported"
        :self-signed-supported="selfSignedSupported" :ssl-ready="sslReady" :ssl-hint="sslHint"
        @reload="emit('reload', false)" @update:busy="(v) => busy = v"
        @ssl-error="onSslError" @ssl-notice="onSslNotice" />


      <!-- 站点「配置原文 / 历史版本与回滚」见 SiteConfPanel：状态与写接口自带，
           这里只负责把「作用在哪个站点」与「还能不能写」传进去。 -->
      <SiteConfPanel :site="editing" :web-supported="webSupported" :can-manage="canManage"
        :is-owner="isOwner" :web-name="webName" :busy="busy" :err-seq="errSeq"
        v-model:manual="confManual" v-model:stale="confStale"
        @changed="emit('reload', true)" @bump-err="bumpErr" />
      </section>
      <!-- 变更预演：只展示影响面。validated=false 必须原样展示，不能把「预览过」
           说成「语法已校验」——那要在真实 apply 里跑 nginx -t 才知道。 -->
      <div v-if="dryRun" id="dry-run-result" class="dry-run" role="status">
        <div class="dry-run-head">变更预演 · {{ dryRun.name }}
          <span class="badge badge-warn">未做语法校验</span>
        </div>
        <div class="dry-run-grid">
          <div><span>目标配置</span><code>{{ dryRun.target }}</code></div>
          <div><span>域名</span><code>{{ dryRun.domains_before.join(', ') || '—' }} → {{ dryRun.domains_after.join(', ') || '—' }}</code></div>
          <div><span>类型</span><code>{{ dryRun.kind_before || '新建' }} → {{ dryRun.kind_after }}</code></div>
          <div><span>站点根目录</span><code>{{ dryRun.root_after }}</code></div>
        </div>
        <div class="dry-run-actions">
          <span class="badge" :class="dryRun.actions.write_conf ? 'badge-primary' : ''">{{ dryRun.actions.write_conf ? '将写配置' : '配置不动' }}</span>
          <span v-if="dryRun.actions.reload_planned" class="badge badge-warn">计划 reload</span>
          <span v-if="dryRun.actions.backup_manual" class="badge badge-info">覆盖前备份手改配置</span>
          <span v-if="dryRun.actions.delete_stale.length" class="badge badge-danger">删除旧配置 {{ dryRun.actions.delete_stale.join(', ') }}</span>
          <span v-if="dryRun.actions.htpasswd_write" class="badge badge-danger">覆盖认证摘要文件</span>
          <span v-if="dryRun.manual_skip" class="badge badge-warn">手动维护：本次不覆盖磁盘</span>
        </div>
        <ul class="dry-run-warnings">
          <li v-for="(w, i) in dryRun.warnings" :key="i">{{ w }}</li>
        </ul>
      </div>
      <p v-if="dryRunErr" id="dry-run-error" class="err-bar" role="alert">{{ dryRunErr }}</p>
      <!-- 「启用」开关已上移到「基础」分区（见 sec-basic）：它是站点级全局属性，
           摆在弹窗最底部、Nginx 原文编辑器之后，既不属于任何导航分区也找不到。
           保存前的校验语义收进「保存并应用」按钮的悬停提示，不再常驻占一行。 -->
      <!-- 操作条吸底：弹窗比视口高时，按钮不会随内容滚走，矮窗口下也点得到。
           错误条**不再**挤在这里——它已上移到弹窗顶部吸顶（见上方 .form-msg），
           字段级错误则各自挂在出问题的输入框旁。 -->
      </div>
    </div>
      <div class="modal-foot">
        <div class="modal-actions">
          <button class="btn-ghost" @click="modalClose">取消</button>
          <button class="btn-ghost" :disabled="busy || dryRunBusy || !webSupported"
            :title="webSupported ? '只读取影响面，不落盘、不写库' : '未接入 Web 服务器，无可预演的下发动作'"
            @click="previewChanges">
            {{ dryRunBusy ? '预演中…' : '预演影响' }}</button>
          <button class="btn-primary" :disabled="busy"
            title="保存前会校验配置语法，校验失败不会影响正在运行的站点；反代后端只接受 http(s)://地址:端口。"
            @click="save">
            {{ busy ? '保存中…' : (editing ? '保存并应用' : '创建并应用') }}</button>
        </div>
      </div>
    </div>
  </div>
  </Teleport>

  <DirectoryPickerDialog :open="pickerOpen" :initial-path="form.root || siteRoot"
    @select="onPickRoot" @cancel="pickerOpen = false" />

  <DirectoryPickerDialog :open="routePickerOpen"
    :initial-path="(form.routes[routePickerIdx]?.root) || siteRoot"
    @select="onPickRouteRoot" @cancel="routePickerOpen = false" />

  <!-- 保存二选一浮层与本弹窗**平级**，不嵌在 `v-if="open"` 块里：它是保存流程的
       一步，但关闭主弹窗时不该连带销毁（见文件头「拆出去的浮层」）。
       ⚠️ 签发弹窗与根证书指引**不在这里**了：它们跟着证书区搬进了 <SiteSslSection>，
       同一个组件内自持开关，父级不必再转发。 -->
  <SiteSaveAskDialog v-model:open="saveAsk" :lead="saveAskLead" @choose="resumeSave" />
  <SiteLogDialog :open="!!viewKind" :site="editing" :kind="viewKind" @close="closeView" />

</template>

<style scoped>
/* WAF 区块（虚线分隔表明它是站点配置的一部分）：「启用 WAF」在上方 .waf-head 同行，
   字段行四段式——档位弹性吸收余量，CC / 突发桶 / 并发连接数按标签宽自适应，观察模式与 IP 名单跨整行。 */
.waf { display: grid; grid-template-columns: minmax(140px, 1fr) max-content max-content max-content;
  align-items: start; gap: 10px 14px; margin-top: 10px;
  border-top: 1px dashed var(--c-border); padding-top: 10px; }
.waf > label.inline { grid-column: 1 / -1; }
.waf label { display: flex; flex-direction: column; gap: 4px; font-size: var(--fs-12); color: var(--c-text-dim); }
.waf label.inline { flex-direction: row; align-items: center; }
.waf label.inline input { width: auto; }
/* IP 名单并入 WAF 区块后作跨列项；抵消 .blk 的 12px 上下边距与 .adv-row 的 8px */
.modal-body .waf > .waf-ip { grid-column: 1 / -1; margin: 0; }
/* 窄窗（弹窗退到 94vw 后内容区不足 ~470px）：字段行退回单列堆叠，防止数值列挤没「档位」 */
@media (max-width: 480px) {
  .waf { grid-template-columns: minmax(0, 1fr); }
}
.blk { display: block; margin-bottom: 12px; font-size: var(--fs-13); color: var(--c-text-dim); }
/* 控件宽度 / 上边距一律由 main.css 的 `.modal .blk input, .modal .blk select`（6px）给。
   此前这里只覆写 input 的 margin-top:4px，select 仍是 6px——「基础信息」里
   名称输入框比同一行的「类型」下拉高 2px（实测），看着就是没对齐。 */
/* 备注块（022）：标签与其它 blk 字段同规格；组件与标签间距同 input 的 margin-top */
.remark-lb { display: block; }
.remark-blk .iremark { margin-top: 6px; }
/* 多路由表：一个站点内多条 `location ^~ <前缀>`。逐行一条，窄屏自然换行。 */
.routes { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 8px; }
.routes-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.routes-title { font-size: var(--fs-12-5); color: var(--c-text); }
.routes-title em { font-style: normal; margin-left: 8px; color: var(--c-text-dim); font-size: var(--fs-12); }
/* 一条路由 = 一行：root 是唯一可伸缩项（grow/shrink），其余固定列永不错行；
   窄到放不下时由 root 收缩兜底，避免 SPA/删除被挤到第二行 */
.route-row { display: flex; gap: 5px; align-items: center; flex-wrap: nowrap; }
/* 前缀列固定宽：它是这张表的主键，太宽会让后面的目标字段被挤出视野 */
.route-row .rt-prefix { flex: 0 0 116px; min-width: 0; }
.route-row .rt-kind   { flex: 0 0 80px; }
.route-row .rt-target { flex: 1 1 220px; min-width: 0; }
.route-row .rt-spa { flex: none; display: flex; align-items: center; gap: 5px;
  font-size: var(--fs-12-5); color: var(--c-text-dim); white-space: nowrap; }
/* 原生勾选框必须复位 width——全局 `input { width: 100% }` 会让它撑满整行 */
.route-row .rt-spa input { width: auto; }
/* 路由级根目录：label 包 input + 目录按钮，整体占弹性宽 */
.route-row .rt-root { flex: 1 1 160px; min-width: 0; display: flex; gap: 8px; align-items: center; }
.route-row .rt-root input { flex: 1 1 auto; min-width: 0; }
.route-row .rt-dir { flex: none; }
.route-row .rt-del { flex: none; }
.routes.has-err .rt-prefix, .routes.has-err .rt-kind { border-color: var(--c-danger); }
/* 反向代理的「应用模板」选择条。Node/Java/Python/.NET 的接入方式相同（都是
   proxy_pass 到本机端口），差异只在运行时与启动命令——故做成预填模板而非新类型。 */
.tpl-row { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 8px;
  align-items: center; }
.tpl-label { font-size: var(--fs-12-5); color: var(--c-text-dim); }
.tpl-chip { font: inherit; font-size: var(--fs-12-5); line-height: 1; padding: 6px 13px;
  cursor: pointer; border-radius: 999px; border: 1px solid var(--c-border);
  background: var(--c-surface-2); color: var(--c-text);
  transition: border-color .15s, background .15s; }
.tpl-chip em { font-style: normal; color: var(--c-text-mute); }
.tpl-chip:hover:not(:disabled) { border-color: var(--c-primary); }
.tpl-chip.is-on { border-color: var(--c-primary); background: var(--c-primary-soft); }
.tpl-chip.is-warn { border-color: var(--c-warn); background: var(--c-warn-bg); }
.tpl-chip:disabled { opacity: .5; cursor: not-allowed; }
/* 紧跟在模板条之后：上下间距一律交给 .sector 的 row-gap（14px），不要在这里
   再叠 2/10px——叠出来的 16px 与相邻字段的 14px 差一档，肉眼就是「这两行更挤」 */
.tpl-note { margin: 0; }
.tpl-note b { font-weight: 500; }
.tpl-note b.is-warn { color: var(--c-warn); }
/* 勾选行统一用 main.css 的 `.chk-row`（首行对齐 + 16px 方框 2px 上边距）。
   此前本组件私有 `.row-inline`（flex-start + 4px）比公共规则低 1.6px，
   与应用弹窗的行为相反——同一个控件在两个弹窗里一个偏上一个偏下。 */
/* 遮罩 / 弹窗框 / 标题行 / 关闭按钮 / 操作条基础式样统一取 main.css 公共类 */

/* 根证书引导与站点编辑都用宽版（宽度与滚动见公共 .modal.wide）；此处只补
   「下内边距归零」——底部留白改由操作条自己承担（站点弹窗是 grid 行，
   操作条自带 padding；公共 .modal-foot 吸底时同理）。 */
.modal.wide { padding-bottom: 0; }
/* 站点编辑弹窗：全屏面板 + 左侧分段导航（2026-10-11，B 方案）。
   结构：.modal(网格 标题 / 中部 / 操作条) > .modal-mid(导航 rail + .modal-body 滚动区)。
   覆盖公共 .modal.wide 的 620px → 全屏面板；特异性 (0,3,1) 压过公共 (0,2,0)。 */
.modal.wide.site-modal {
  /* 96vw 再叠加 .mask 的 clamp 内边距会溢出视口，改 100% 由 mask 统一控边 */
  width: min(1180px, 100%);
  height: min(94vh, 960px);
  max-height: 96vh;
  display: grid;
  grid-template-rows: auto 1fr auto;
  grid-template-columns: 1fr;
  padding: 0;
  /* ⚠️ 必须同步覆写这两个变量：公共 .modal-head 用它们的**负值**外扩
     （margin: -py -px 12px / padding: py px 12px），本是为抵消弹窗自身内边距而设计。
     padding 归零后不覆写，标题行会被推出容器、再被 overflow:hidden 裁掉——
     表现为标题与关闭按钮贴死上边与左边。与 TrashPanel / SqlConsole 同款全幅面板同口径。 */
  --modal-py: 0;
  --modal-px: 0;
  overflow: hidden;
}
/* 变量归零后 head 失去内边距，此处显式补（与 .modal-body 的 18/22 左对齐） */
.modal.wide.site-modal > .modal-head { grid-row: 1; margin: 0; padding: 14px 22px 12px;
  border-bottom: 1px solid var(--c-border); }
.modal.wide.site-modal > .modal-mid { grid-row: 2; display: flex; min-height: 0; }
.modal.wide.site-modal > .modal-foot {
  grid-row: 3; position: static; margin: 0; padding: 12px 22px;
  background: var(--c-surface-2); border-top: 1px solid var(--c-border);
}
/* 内部操作条不再自行吸底（弹窗为 grid 行，天然固定底部），吸底与背景由 grid 行承担。 */
.modal.wide.site-modal > .modal-foot .modal-actions { position: static; margin: 0;
  padding: 0; border-top: 0; background: none; }
/* 左侧分段导航 rail：点按平滑滚动到对应 .sector；当前分区由 onBodyScroll 高亮 */
.nav-rail {
  width: 176px; flex: none; overflow-y: auto;
  border-right: 1px solid var(--c-border);
  padding: 14px 10px; background: var(--c-surface-2);
  display: flex; flex-direction: column; gap: 2px;
}
.nav-item {
  display: block; width: 100%; text-align: left;
  border: 0; background: none; cursor: pointer;
  padding: 8px 10px; border-radius: var(--radius-xs);
  font: inherit; font-size: var(--fs-13); color: var(--c-text);
}
.nav-item:hover { background: var(--c-hover); }
.nav-item.active { background: var(--c-primary-soft); color: var(--c-primary); font-weight: 600; }
/* 分区内有字段级错误：rail 上亮红点（用户切到别的分区后仍找得到问题在哪） */
.nav-item { position: relative; }
.nav-item.has-err { color: var(--c-danger); }
.nav-dot { position: absolute; top: 50%; right: 8px; transform: translateY(-50%);
  width: 6px; height: 6px; border-radius: 50%; background: var(--c-danger); }
/* 内容滚动区与分区卡片 */
.modal-body { flex: 1; min-width: 0; min-height: 0; overflow-y: auto; position: relative; padding: 18px 22px 8px; }
/* 全屏后横向空间充足：分区内简单输入框双列排布，宽块（路由表 / 代码编辑器 /
   证书列表 / 提示）整宽跨两列。整列块用 1fr 1fr，列间距 18、行距 14。 */
.modal-body .sector { max-width: 980px; margin: 0 auto 22px;
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 18px; row-gap: 14px; align-items: start; }
/* 基础信息首行三列：名称 / 类型 / 域名同行，域名可填多个故给略宽权重；其余字段仍跨整行 */
.modal-body .sector#sec-basic { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.35fr); }
/* 分区之间补一条分隔线：滚动长表单时边界只靠标题文字可辨，与左侧 rail 的「分段」感对不上 */
.modal-body .sector + .sector { border-top: 1px solid var(--c-border); padding-top: 20px; }
/* ⚠️ 必须写 margin:0 而不是只写 margin-bottom：main.css 的 `.modal .blk { margin: 12px 0 }`
   是**简写**，本页 .blk 只覆盖了 margin-bottom，margin-top:12px 仍在生效——与 row-gap
   叠加成 26px（设计为 14），首行字段与分区标题之间也凭空多 12px。 */
.modal-body .sector > .blk { margin: 0; }
/* 整宽元素：跨两列 */
.modal-body .sector > .blk.full,
.modal-body .sector > .chk-row.full,
.modal-body .sector > .routes,
.modal-body .sector > .tpl-row,
.modal-body .sector > .waf,
.modal-body .sector > .cc,
.modal-body .sector > .adv,
.modal-body .sector > .hint-note { grid-column: 1 / -1; }
/* 网格子项一律由 row-gap 控距：.hint-note 自带 14px 下边距，与 row-gap 叠加成 28px，
   比字段之间的 14px 多一倍。 */
.modal-body .sector > .hint-note { margin-bottom: 0; }
/* WAF 标题行：启用 WAF + 策略模板选择 + /waf 入口同处一行，不再为入口单占一行网格 */
.modal-body .sector > .waf-head { grid-column: 1 / -1; display: flex; align-items: center;
  gap: 6px 12px; flex-wrap: wrap; }
.waf-head > .waf-on { display: inline-flex; align-items: center; gap: 6px;
  margin: 0 auto 0 0; font-size: var(--fs-13); color: var(--c-text); white-space: nowrap; }
.waf-head > .waf-on input { width: auto; }
.waf-tpl { width: auto; max-width: 170px; height: 28px; padding: 0 8px; font-size: var(--fs-12); }
.waf-goto { font-size: var(--fs-12); white-space: nowrap; }
.waf-goto:hover { text-decoration: underline; }
/* 标题与首个字段之间就是 row-gap 的 14px：此前额外加了 2px 下边距，同一份表单里
   第一段是 16px、其余段是 14px（量出来的 2px 差，肉眼就是「标题下留白不一致」）。 */
.modal-body .sector-h { grid-column: 1 / -1; font-size: var(--fs-14); font-weight: 700; margin: 0; color: var(--c-text); }
/* 这里原先有一条「通用宽版弹窗操作条吸底」的本地规则（.modal.wide .modal-actions
   自带 sticky + 硬编码 20px 负边距）。它是 scoped 的，只可能命中本组件自己渲染的元素，
   而本组件唯一的 .modal-actions 就在 .modal-foot 里，已被上一条 `position: static;
   margin: 0` 压掉——等于从未生效的死代码。吸底已收归 main.css 的公共 .modal-foot。 */

/* ── 弹窗内的报错：标题行内的通用条（吸顶）+ 字段级红字，两者分工明确 ── */
/* 通用消息条跟着公共 .modal-head **整体吸顶**（不再自己做第二个 sticky）：
   ① flex-basis:100% 让它独占标题下方的第二行；② 底色必须**不透明**，
   否则半透明底会让滚上来的字段文字透出；③ 外观取公共 .err-bar，此处只调排布。 */
.modal.wide.site-modal > .modal-head > .form-msg { flex-basis: 100%; margin: 0; }
/* .field-err / .err-bar（含抖动动画与 prefers-reduced-motion 降级）已提到 main.css
   公共规则。.ssl-opt（签发方式选择）随 <SiteSslDialog> 搬进了它的 scoped 样式——
   scoped 只作用于本组件渲染的元素，留在这里等于永不再命中的死代码。 */
/* SSL 证书区块：位于「编辑站点」弹窗内，与 WAF 同用虚线分隔，表明它是站点配置的一部分 */
/* 自定义配置片段（019）：与 WAF / SSL 同范式（虚线分隔 = 站点配置的一部分）。
   原文用等宽字体；只读态（非 owner）仍可选中复制。 */
.cc { margin-top: 10px; border-top: 1px dashed var(--c-border); padding-top: 12px; }
.cc-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.cc-title { display: flex; align-items: center; gap: 6px; font-size: var(--fs-13); font-weight: 600; color: var(--c-text); }
.cc-text { width: 100%; min-height: 96px; resize: vertical; font-size: var(--fs-14); line-height: 1.55; }
.cc-note { margin: 6px 0 0; }
/* 高级配置（020）：与 WAF / SSL 同范式（虚线分隔 = 站点配置的一部分）。
   内部是纵向堆叠的几个字段：选项多、且 HSTS 勾开后还会长出附加项，
   做成两列网格反而会让跟随出现的输入框跳位。 */
.adv { margin-top: 10px; border-top: 1px dashed var(--c-border); padding-top: 12px;
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 18px; row-gap: 11px; align-items: start; }
/* 高级配置首行：www 跳转 / TLS 版本下限 / 加密套件档位 三列同行 */
.adv.adv-tls { grid-template-columns: repeat(3, minmax(0, 1fr)); }
/* 卡片内简单输入框双列；标题 / 整宽文本域 / 提示 / 日志操作条跨两列 */
/* 同 .sector：必须整条 margin 归零，否则 .modal .blk 的 margin-top:12px 与 row-gap 叠加 */
.modal-body .adv > .blk { margin: 0; }
.modal-body .adv > .adv-head,
.modal-body .adv > .blk.full,
.modal-body .adv > .adv-row.full,
.modal-body .adv > .hint-note,
.modal-body .adv > .adv-note,
.modal-body .adv > .adv-warn,
.modal-body .adv > .log-confirm { grid-column: 1 / -1; }
.adv-head { margin-bottom: 6px; }
.adv-title { display: flex; align-items: center; gap: 6px; font-size: var(--fs-13); font-weight: 600; color: var(--c-text); }
.adv-row { margin-bottom: 8px; }
/* 与输入框同口径 6px：此前 select 是 4px、input 是 6px，同一行里高差 2px */
.adv-row select { width: 100%; margin-top: 6px; }
/* textarea 的盒顶比同字段的 input 天生低 3.4px（Chrome 实测：margin 0 时视觉间距
   7.2px，input 是 3.8px），故这里比 input 的 6px 少 3.4px——2.6px 时两者视觉间距
   都是 9.8px。别改成 6px「求一致」，那会让 IP 白/黑名单比别的字段低 3.4px。 */
.adv-text { width: 100%; min-height: 74px; resize: vertical; font-size: var(--fs-14); line-height: 1.55; margin-top: 2.6px; }
.adv-warn { margin: 6px 0 8px; }
/* HSTS 整组通栏：勾选行独占一行，附加项收在通栏缩进组内（左侧竖线），不与 TLS 字段错位。 */
.adv-chk { grid-column: 1 / -1; }
.hsts-sub {
  grid-column: 1 / -1;
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 18px; row-gap: 10px; align-items: start;
  margin-top: 2px; padding: 2px 0 2px 12px;
  border-left: 2px solid var(--c-border);
}
.hsts-sub > .blk { margin: 0; }
.hsts-sub > .adv-row { margin-bottom: 0; }
.hsts-sub > .adv-warn { grid-column: 1 / -1; margin: 0; }
.hsts-chks { display: flex; flex-direction: column; gap: 8px; }
.adv-note { margin: 8px 0 0; }
/* 021：IP 黑名单在白名单非空时禁用 + 视觉降权 */
.is-dim { opacity: .5; }
.is-dim textarea { pointer-events: none; }
/* 站点日志分两栏：访问/错误各自勾选、级别与查看/清空按钮归在同一栏内 */
.log-col { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; min-width: 0; }
.log-level { display: flex; align-items: center; gap: 8px; font-size: var(--fs-13); color: var(--c-text-dim); }
.log-level select { width: auto; margin-top: 0; font-size: var(--fs-12); }
/* 021：站点日志操作区 + 内联清空确认条 */
.log-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.log-confirm {
  display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
  margin: 8px 0 0; padding: 8px 10px; border-radius: var(--radius-xs);
  background: color-mix(in srgb, var(--c-danger) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--c-danger) 35%, transparent);
  font-size: var(--fs-12); color: var(--c-text);
}
.log-confirm > span { flex: 1 1 auto; min-width: 180px; }
/* 窄视口（弹窗 ≈ 96vw 已不足 ~760px）回退单列：双列会被输入框宽度挤爆，
   且全宽项保持跨两列也无害（单列下本就整宽）。 */
@media (max-width: 720px) {
  .modal.wide.site-modal .modal-body .sector,
  .modal.wide.site-modal .modal-body .adv,
  .modal.wide.site-modal .modal-body .hsts-sub { grid-template-columns: 1fr; }
  .modal.wide.site-modal .modal-body .sector > .blk,
  .modal.wide.site-modal .modal-body .adv > .blk { grid-column: auto; }
  /* 窄屏 rail 转顶部横向 tab：176px 固定宽在 96vw 弹窗里会吃掉约 1/4 内容宽度 */
  .modal.wide.site-modal > .modal-mid { flex-direction: column; }
  .modal.wide.site-modal .nav-rail { width: auto; flex: none; flex-direction: row;
    overflow-x: auto; border-right: 0; border-bottom: 1px solid var(--c-border); padding: 8px 10px; }
  .modal.wide.site-modal .nav-item { width: auto; white-space: nowrap; padding: 6px 12px; }
}
/* 矮窗（≤600px 高）：纵向 rail + 内容区双层滚动操作路径太长，同样转横向 tab 把高度让给内容 */
@media (max-height: 600px) {
  .modal.wide.site-modal > .modal-mid { flex-direction: column; }
  .modal.wide.site-modal .nav-rail { width: auto; flex: none; flex-direction: row;
    overflow-x: auto; border-right: 0; border-bottom: 1px solid var(--c-border); padding: 8px 10px; }
  .modal.wide.site-modal .nav-item { width: auto; white-space: nowrap; padding: 6px 12px; }
}
/* 根目录字段下的「站点根目录」边界说明 */
/* 与 .fg-hint / .field-err 同一档上边距（6px），说明文字不要各写一档 4/5/6px */
.root-hint { display: block; margin-top: 6px; }
.root-hint code { font-size: var(--fs-12); }
/* 路由表条数无上限会让分区无限增长，给可视上限、滚动收在表内 */
.routes { max-height: 45vh; overflow-y: auto; }
/* 标题层级统一：区块标题一律 13px/600（.routes-title 原 12.5px 比同级低半级） */
.routes-title { font-size: var(--fs-13); }
/* 模板 chip 选中态加强：此前选中只改边框 + 浅底，与 hover（仅改边框）几乎分不出来 */
.tpl-chip.is-on { color: var(--c-primary); font-weight: 600; box-shadow: inset 0 0 0 1px var(--c-primary); }

/* 变更预演：只读影响面，底色用信息色而非成功色——它不是「已校验通过」。 */
.dry-run { margin: 10px 0; padding: 10px 12px; border-radius: var(--radius-sm);
  border: 1px solid var(--c-border-strong); background: var(--c-surface-2); }
.dry-run-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px;
  font-size: var(--fs-13); font-weight: 600; }
.dry-run-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 12px; }
.dry-run-grid > div { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dry-run-grid span { font-size: var(--fs-12); color: var(--c-text-dim); }
.dry-run-grid code { font-size: var(--fs-12); overflow-wrap: anywhere; }
.dry-run-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.dry-run-warnings { margin: 8px 0 0; padding-left: 18px; font-size: var(--fs-12); color: var(--c-text-dim); }
@media (max-width: 720px) { .dry-run-grid { grid-template-columns: 1fr; } }

</style>
