<script setup lang="ts">
/**
 * 应用「新建 / 编辑」弹窗（从 AppsView 拆出）。
 *
 * 边界：表单回填 / 校验 / 保存发起 / 字段指引 / 分区导航 / 目录选择器全部自持；
 * 父级只负责「打开哪一个应用」，并传入它已经在刷新的只读数据（运行时目录、系统包、
 * 系统用户）与保存成功后的列表刷新。表单初始化由本组件自持（`watch(() => props.open)`）：
 * 父级 openEdit 里调子组件方法行不通——DOM 更新是异步的，那一刻子组件还没挂载。
 *
 * ⚠️ 分区内的字段不要搬进更小的子组件：跨列 grid-column 靠本组件 scoped 的 `>`
 *    选择器，Vue 3.5 不给子组件根节点补父级 data-v，搬走后跨列规则静默全废。
 */
import { ref, computed, nextTick, watch } from 'vue'
import { api, errorText, errorFieldDetail, ValidationError } from '@/api/client'
import { API } from '@/api/endpoints'
import type { AppInfo, AppRuntimeInfo } from '@/api/types'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import DirectoryPickerDialog from '@/components/DirectoryPickerDialog.vue'
import { useModal } from '@/composables/useModal'
import { useSectionNav } from '@/composables/useSectionNav'
import { toast } from '@/composables/useToast'
import { allFieldHints, FIELD_LABELS } from '@/composables/appsFieldGuide'
import {
  defaultExecFor, defaultExecForPort, execPortConflict, initialExecStart,
  isPristineDefault, leadingEnvAssignment, nextExecOnRuntimeChange,
} from '@/composables/appsRuntimeDefaults'
import { parentPath } from '@/composables/filePath'

const props = defineProps<{
  open: boolean
  /** 正在编辑的应用；null = 新建 */
  app: AppInfo | null
  /** 运行时目录（后端 /apps/catalog 下发，单一事实源） */
  runtimes: AppRuntimeInfo[]
  /** 已安装系统包（只用于「系统包未装」提示） */
  installedPkgs: Set<string>
  /** 包状态是否可探测：失败时静默不显示「未装」结论 */
  pkgDetectable: boolean
  /** 本机系统用户（运行用户下拉的真实数据源） */
  systemUsers: { name: string; uid: number; login_allowed: boolean }[]
}>()
const emit = defineEmits<{
  'update:open': [boolean]
  /** 保存成功：父级刷新列表（弹窗不再自己拉列表） */
  saved: []
}>()

const editing = computed(() => props.app)
const modalBox = ref<HTMLElement | null>(null)
const modalBody = ref<HTMLElement | null>(null)
const formError = ref('')
const fieldErrs = ref<Record<string, string>>({})
const errSeq = ref(0)
const saving = ref(false)

// ── 表单模型 ──
function emptyForm() {
  return {
    name: '', runtime: '', workdir: '', execStart: '', runUser: '',
    port: null as number | null, autoRestart: true, enabled: true, domains: '',
    env: [] as { k: string; v: string }[],
  }
}
const form = ref(emptyForm())
/**
 * 启动命令当前是否仍是自动预填值：切运行时据此判断「换默认」还是「保留用户内容」。
 * 非响应式——只参与事件处理，不进模板；用户一编辑就作废。
 */
let execBaseline = ''
/** 切运行时后保留了用户自定义命令：需要提示确认它是否适配新运行时。 */
const customKeptOnRuntimeChange = ref(false)
/** 工作目录里 package.json 的 npm scripts（只做快捷填充，不执行）。 */
const scriptHints = ref<{ name: string; command: string }[]>([])

const curRuntime = computed(() => props.runtimes.find(r => r.key === form.value.runtime) ?? null)
/** 每个输入框填什么：运行时相关三项 + 与运行时无关三项（见 composables/appsFieldGuide.ts）。
 *  后端只下发「用途 / 什么时候选」，没下发「这五个框各填什么」——那段靠这里补。 */
const fieldHints = computed(() => allFieldHints(form.value.runtime))
/** 字段名 → 该框填什么。指引就地挂在各输入框下方，不再集中成一块教程：
 *  集中块把「工作目录怎么填」写在「基础」分区里，用户滚到那个框时早看不着了；
 *  且其中「运行用户」「启动命令」两条与字段自身 hint 逐字重复。 */
const fieldHintMap = computed<Record<string, string>>(
  () => Object.fromEntries(fieldHints.value.map(h => [h.field, h.what])),
)

/**
 * 字段说明气泡的正文。原来每个输入框下面都压着 1~3 行解释，十个字段就把
 * 弹窗撑到要滚两屏；现在这些「怎么填」的补充说明统一收进字段名后的 ⓘ，
 * 版面上只保留**错误**（.field-err）和**后果警告**（.fg-hint.is-warn）。
 */
const nameHintText = computed(() => [
  editing.value
    ? '应用名同时是 systemd 单元名与反代站点名，改名等于换单元 + 换站点。'
    : '',
  fieldHintMap.value[FIELD_LABELS.name] ?? '',
].filter(Boolean).join('\n'))

/** 运行时说明：它是什么 + 什么时候该选它（后端 catalog 的原话）。 */
const runtimeHintText = computed(() => {
  const r = curRuntime.value
  return r ? `${r.purpose}\n${r.choose_when}` : ''
})

const workdirHintText = computed(() => fieldHintMap.value[FIELD_LABELS.workdir] ?? '')

/** 启动命令：书写规则 + 运行时建议 + 该运行时的构建方式，合成一条。 */
const execHintText = computed(() => [
  '填程序名或绝对路径；带参数如 node server.js --port 3000。',
  fieldHintMap.value[FIELD_LABELS.execStart] ?? '',
  curRuntime.value?.build_hint ? `构建：${curRuntime.value.build_hint}` : '',
].filter(Boolean).join('\n'))

const userOpen = ref(false)
const userOptions = computed(() => {
  const list = [{ name: '', label: '自动分配（site-<应用名>）' }]
  for (const u of props.systemUsers) {
    list.push({ name: u.name, label: `${u.name} (uid ${u.uid})${u.login_allowed ? '' : ' · 禁止登录'}` })
  }
  // 编辑态若现值已不在本机账户列表中，补一项保住回填值
  if (form.value.runUser && !list.some(u => u.name === form.value.runUser)) {
    list.push({ name: form.value.runUser, label: form.value.runUser })
  }
  return list
})

const domainsHintText = computed(() => fieldHintMap.value[FIELD_LABELS.domains] ?? '')

/** 运行时系统包缺失。只在能探测（有 package.manage）时给结论：
 *  没装 nodejs 时选了 Node 也起不来，这条必须醒目且紧贴运行时选择。 */
const runtimePkgMissing = computed(() => {
  const r = curRuntime.value
  if (!r?.runtime_pkg || !props.pkgDetectable) return false
  return !props.installedPkgs.has(r.runtime_pkg)
})

function clearFieldErr(k: string) {
  if (!fieldErrs.value[k]) return
  const next = { ...fieldErrs.value }
  delete next[k]
  fieldErrs.value = next
}
function showErr(msg: string) {
  formError.value = msg
  errSeq.value++
}

/**
 * 目录 / 文件选择器（复用 /files/list 在服务器浏览目录树）。
 * mode='dir' 选工作目录；mode='file' 选启动命令的可执行文件。
 * 同一组件实例按 pickerTarget 分流，避免重复挂载。
 */
const pickerOpen = ref(false)
const pickerMode = ref<'dir' | 'file'>('dir')
const pickerTarget = ref<'workdir' | 'exec'>('workdir')
/** 文件模式着陆点：命令往往是「程序 参数」，取首个 token；绝对路径则展开到父目录。 */
const pickerInitialPath = computed(() => {
  if (pickerTarget.value === 'exec') {
    const first = form.value.execStart.trim().split(/\s+/)[0]
    if (first?.startsWith('/')) return parentPath(first)
  }
  return form.value.workdir || '/'
})
function openWorkdirPicker() { pickerTarget.value = 'workdir'; pickerMode.value = 'dir'; pickerOpen.value = true }
function openExecPicker() { pickerTarget.value = 'exec'; pickerMode.value = 'file'; pickerOpen.value = true }
function onPick(p: string) {
  if (pickerTarget.value === 'workdir') { form.value.workdir = p; clearFieldErr('workdir') }
  else { form.value.execStart = p; onExecInput() }
  pickerOpen.value = false
}

/**
 * 弹窗内的分区导航：与「新增网站」弹窗同款——左侧 rail 点按滚动到分区，滚动时
 * 反向高亮；分区内有字段级错误时 rail 亮红点，用户切到别的分区仍找得到问题在哪。
 * 段名必须如实对应段内字段——此前站点弹窗曾因「安全与性能」里塞着自定义片段这类
 * 名实不符的项，找东西只能靠猜。
 */
const navSections = [
  { id: 'sec-basic', label: '基础' },
  { id: 'sec-process', label: '进程配置' },
  { id: 'sec-hosting', label: '网站托管' },
  { id: 'sec-env', label: '环境变量' },
] as const
/** 字段 → 所属分区。字段级错误映射回 rail；env${i} 按前缀归入环境变量段。 */
const FIELD_SEC: Record<string, string> = {
  name: 'sec-basic', runtime: 'sec-basic', port: 'sec-basic',
  workdir: 'sec-process', exec_start: 'sec-process', run_user: 'sec-process',
  domains: 'sec-hosting',
}
function fieldSection(key: string): string {
  return FIELD_SEC[key] ?? (key.startsWith('env') ? 'sec-env' : '')
}
// 分区导航（点按滚动 / 滚动高亮 / 错误红点）与站点弹窗共用一份实现。
const {
  activeSec, secErrs, scrollToSec, onBodyScroll, lockHighlight, resetTop,
} = useSectionNav({
  body: modalBody,
  sections: navSections,
  fieldErrs,
  fieldSection,
})
/** 字段出错（前端校验或后端 detail.field）时滚到对应分区并聚焦输入框，不让用户自己找。 */
function revealField(key: string) {
  const sec = fieldSection(key)
  if (sec) activeSec.value = sec
  // 与点导航同理：错误定位滚动的落点未必等于出错分区顶部，锁住高亮别被弹回去
  lockHighlight()
  nextTick(() => {
    const body = modalBody.value
    const el = body?.querySelector<HTMLElement>(`[data-f="${key}"]`)
    if (!body || !el) return
    body.scrollTo({ top: Math.max(0, el.offsetTop - 40), behavior: 'smooth' })
    el.querySelector<HTMLElement>('input, select, textarea')?.focus()
  })
}

/**
 * 只补启动命令的空值；默认命令取自后端 catalog（单一事实源），
 * 已保存 / 已手填的命令一律保留，未知运行时保持空交给校验。
 */
function syncExecDefault() {
  if (!curRuntime.value) return
  const filled = initialExecStart(form.value.execStart, props.runtimes, form.value.runtime)
  if (filled !== form.value.execStart) form.value.execStart = filled
  const d = defaultExecFor(props.runtimes, form.value.runtime)
  execBaseline = isPristineDefault(filled, d) ? d : ''
}

/** 打开弹窗时预填端口与启动命令——只填空值，不覆盖已有内容。 */
function syncRuntimeDefaults() {
  const r = curRuntime.value
  if (!r) return
  if (form.value.port === null || form.value.port === 0) form.value.port = r.default_port || null
  syncExecDefault()
}

/** 用户改了启动命令：从「自动预填」变成「自定义」，之后切运行时也不许覆盖。 */
function onExecInput() {
  execBaseline = ''
  customKeptOnRuntimeChange.value = false
  clearFieldErr('exec_start')
}

/**
 * 改端口时同步命令里的端口：命令里显式写了监听端口（`--port 3000` / `-b 1.2.3.4:8000`）
 * 就以字段为准改写，否则改完端口保存会被自己的端口一致性校验拦下，而命令是用户没动过的。
 */
function onPortInput() {
  form.value.execStart = defaultExecForPort(form.value.execStart, curRuntime.value, form.value.port)
  // 端口同步改的还是「自动预填值」，基线要跟着走；否则下一次切运行时会把它误认成用户自定义
  if (execBaseline) execBaseline = form.value.execStart.trim()
  clearFieldErr('port')
}

function onRuntimeChange() {
  // 端口是显式重置：换语言等于换一套默认值，保留上一个端口只会误导。
  form.value.port = curRuntime.value?.default_port || null
  // 启动命令不同：仍是自动预填值才换新默认值，用户改过的自定义命令原样保留。
  const d = defaultExecFor(props.runtimes, form.value.runtime)
  form.value.execStart = nextExecOnRuntimeChange(form.value.execStart, execBaseline, d)
  execBaseline = isPristineDefault(form.value.execStart, d) ? d : ''
  // 保留了自定义命令但换了运行时：提示用户确认命令是否适配，不静默替他改
  customKeptOnRuntimeChange.value = execBaseline === '' && !!form.value.execStart.trim()
  clearFieldErr('runtime'); clearFieldErr('port'); clearFieldErr('exec_start')
}

function addEnvRow() { form.value.env.push({ k: '', v: '' }) }
function removeEnvRow(i: number) {
  form.value.env.splice(i, 1)
  // 删除行后索引重排，旧 env${i} 错误 key 会错位——统一清空所有 env* 字段错误，
  // 待用户下次保存时再逐字段校验，避免错误提示贴到错误行
  const next = { ...fieldErrs.value }
  for (const k of Object.keys(next)) if (k.startsWith('env')) delete next[k]
  fieldErrs.value = next
}

async function save() {
  saving.value = true
  formError.value = ''
  const errs: Record<string, string> = {}
  try {
    const name = form.value.name.trim()
    const domains = form.value.domains.split(/[,\s]+/).filter(Boolean)
    // 前端只做格式提示，后端为准；逐字段收集，一次全标出（不抛第一个就中断）
    if (!name) errs.name = '应用名不能为空'
    if (!form.value.runtime) errs.runtime = '请选择运行时'
    if (!form.value.workdir.trim()) errs.workdir = '工作目录不能为空'
    else if (!form.value.workdir.trim().startsWith('/')) errs.workdir = '工作目录须为绝对路径'
    // 域名只接受主机名：带 :端口 / http:// 的写法会被后端 400（server_name 接不住），
    // 且用户真实意图往往是「改反代端口」——那由「监听端口」字段决定，这里就近说清。
    const badDomain = domains.find(d => d.includes(':') || d.includes('/'))
    if (badDomain) {
      errs.domains = `只填主机名：「${badDomain}」不要带端口或 http://（对外端口由上面的「监听端口」决定）`
    }
    const exec = form.value.execStart.trim()
    if (!exec) errs.exec_start = '启动命令不能为空'
    else if (exec.split(/\s+/)[0].includes('/') && !exec.startsWith('/')) {
      // 与后端 exec_start_is_valid 同规则：systemd 只接受程序名或绝对路径
      errs.exec_start = 'systemd 不接受 ./app 这类相对路径，请用程序名（app）或绝对路径'
    } else {
      // 与后端 validate_exec 同口径：赋值前缀 systemd 会当可执行文件，端口不一致会 502。
      const envKey = leadingEnvAssignment(exec)
      // 端口留空时后端会用运行时默认端口，前端校验也要用同一个有效值。
      const effectivePort = form.value.port ?? (curRuntime.value?.default_port || null)
      const declared = execPortConflict(exec, effectivePort)
      if (envKey) {
        errs.exec_start = `启动命令里不要写 ${envKey}=… 形式的环境变量赋值，请填到下方「环境变量」字段`
      } else if (declared !== null) {
        errs.exec_start = `命令里的监听端口 ${declared} 与监听端口字段 ${effectivePort} 不一致，反代会指向 ${effectivePort}；请改成一致`
      }
    }
    for (const [i, row] of form.value.env.entries()) {
      if (!row.k && !row.v) continue
      if (!row.k) { errs[`env${i}`] = '环境变量名不能为空'; continue }
      if (/[\r\n=]/.test(row.k)) { errs[`env${i}`] = '变量名不能含换行或 ='; continue }
      if (/[\r\n]/.test(row.v)) { errs[`env${i}`] = '变量值不能含换行' }
    }
    const firstBad = Object.keys(errs)[0]
    if (firstBad) {
      fieldErrs.value = errs
      revealField(firstBad)
      throw new ValidationError('请修正标红的字段')
    }

    const payload = {
      runtime: form.value.runtime,
      workdir: form.value.workdir.trim(),
      exec_start: exec,
      // 运行用户：留空要**真的提交空串**，不能提交 null 或省略该字段。
      // PATCH 的语义是「省略/null = 沿用库里现值」——编辑态提交 null 等于让
      // 「留空则自动分配 site-<应用名>」这句 placeholder 完全不生效（旧数据
      // run_user 为空时连自动建号都不会发生，进程继续以 root 跑）。
      // 空串在后端被归一化成「自动分配」，见 ensure_run_user。
      run_user: form.value.runUser.trim(),
      env: form.value.env.filter(r => r.k).map(r => [r.k, r.v]) as [string, string][],
      port: form.value.port ?? undefined,
      auto_restart: form.value.autoRestart,
      domains,
      enabled: form.value.enabled,
    }
    const target = props.app
    let restarted = false
    if (target) {
      // name 不支持改：它同时是 systemd 单元名片段与站点名，改名等于换单元+换站点
      const res = await api.patch<{ restarted?: boolean }>(API.apps.patch(target.id), payload)
      restarted = res?.restarted === true
    } else {
      await api.post(API.apps.create(), { ...payload, name })
    }
    // ⚠ 提示必须**按实际托管状态**说：停用态压根没建站点，说「已自动建立」是不实描述。
    const wasEditing = !!target
    const managed = form.value.enabled
    close()
    emit('saved')
    toast(
      wasEditing
        ? (managed
          ? `已更新应用 ${name}${restarted ? '，已重启使新配置生效' : ''}`
          : `已更新应用 ${name}（未托管：站点已撤下、单元已删除）`)
        : (managed ? `已创建应用 ${name}（单元已装、反代站点已下发）` : `已登记应用 ${name}（未托管：未装单元、未建站点）`),
    )
  } catch (e) {
    // 后端 400 的 detail.field 落到对应输入框；其余归入弹窗顶部通用条
    const f = errorFieldDetail(e)
    if (f?.field) {
      fieldErrs.value = { ...fieldErrs.value, [f.field]: f.reason || errorText(e) }
      revealField(f.field)
    }
    showErr(errorText(e))
  } finally {
    saving.value = false
  }
}

// 弹窗打开即按当前目标回填：编辑态保留已保存内容，新建态预选第一个非 custom 运行时。
// 错误状态一并清空——下次打开不该顶着上一次未提交的红条。
function initForm() {
  const a = props.app
  execBaseline = ''
  customKeptOnRuntimeChange.value = false
  fieldErrs.value = {}
  formError.value = ''
  if (a) {
    form.value = {
      name: a.name,
      runtime: a.runtime,
      workdir: a.workdir,
      execStart: a.exec_start,
      runUser: a.run_user ?? '',
      port: a.port,
      autoRestart: a.auto_restart,
      enabled: a.enabled,
      domains: a.domains.join(', '),
      env: a.env.map(([k, v]) => ({ k, v })),
    }
  } else {
    form.value = emptyForm()
    // 默认选第一个非 custom 的运行时，省一次点击
    form.value.runtime = props.runtimes.find(r => r.key !== 'custom')?.key ?? ''
  }
  // 编辑同样要走预填：库里 exec_start 为空时（旧数据 / 外部写入）按运行时补默认值；
  // 有已保存命令则原样展示，绝不用默认值盖掉用户此前保存的内容。
  syncRuntimeDefaults()
}

/** 每次打开都从第一段顶部开始：上次停在哪段不该带进新的一次编辑。 */
watch(() => props.open, (v) => {
  if (!v) return
  initForm()
  nextTick(() => resetTop())
})

/** 目录晚于弹窗返回时（首次进页面点得快）补齐运行时与默认值；只填空值，不覆盖用户输入。 */
watch(() => props.runtimes, () => {
  if (!props.open) return
  if (!props.app && !form.value.runtime) {
    form.value.runtime = props.runtimes.find(r => r.key !== 'custom')?.key ?? ''
  }
  syncRuntimeDefaults()
})

/** 工作目录里可用的启动入口；失败按「没有可推荐项」处理，不阻断表单——
 *  候选只是快捷填充，启动命令始终可手填。 */
let scriptSeq = 0
async function loadScriptHints() {
  const seq = ++scriptSeq
  const dir = form.value.workdir.trim()
  if (!props.open || !form.value.runtime || !dir) {
    scriptHints.value = []
    return
  }
  try {
    const r = await api.get<{ scripts: { name: string; command: string }[] }>(
      API.apps.scriptHints(dir, form.value.runtime, form.value.port),
    )
    if (seq === scriptSeq) scriptHints.value = r?.scripts ?? []
  } catch {
    // 目录里没有可识别入口 / 无读权限都属正常，不影响手工填写
    if (seq === scriptSeq) scriptHints.value = []
  }
}
watch(
  [() => props.open, () => form.value.runtime, () => form.value.workdir, () => form.value.port],
  () => { void loadScriptHints() },
)

function close() { emit('update:open', false) }
// 弹窗统一行为：Esc 关闭 + 焦点陷阱 + 关闭后焦点返还。
// modalClose 是统一关闭出口（离场动画 + 焦点返还）：X / 点遮罩 / 取消按钮都走它。
const { close: modalClose } = useModal(() => props.open, modalBox, close)
</script>
<template>
    <!-- 新建 / 编辑弹窗 -->
    <Teleport to="body">
    <div v-if="open" class="mask" @click.self="modalClose">
      <div ref="modalBox" class="modal wide app-modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">{{ editing ? `编辑应用 ${editing.name}` : '新建应用' }}</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="modalClose">
            <Icon name="close" :size="16" />
          </button>
          <!-- 通用错误条放进标题行：与「新增网站」同款——标题行整体吸顶，
               滚到任何分区都看得见，也不会和第二个 sticky 元素互相盖。 -->
          <p v-if="formError" :key="'fe' + errSeq" class="err-bar form-msg" role="alert">
            <Icon name="alert" :size="15" class="ic" /><span>{{ formError }}</span>
          </p>
        </div>

        <div class="modal-mid">
          <nav class="nav-rail" aria-label="配置分区">
            <button v-for="s in navSections" :key="s.id" type="button" class="nav-item"
              :class="{ active: activeSec === s.id, 'has-err': secErrs[s.id] }"
              :title="secErrs[s.id] ? '该分区内有字段未填对' : s.label"
              @click="scrollToSec(s.id)">{{ s.label }}<i v-if="secErrs[s.id]" class="nav-dot" aria-hidden="true" /></button>
          </nav>

          <div ref="modalBody" class="modal-body" @scroll="onBodyScroll">
            <!-- ① 基础：这是什么应用、跑在哪个端口。关键三项集中在首屏。 -->
            <section class="sector" id="sec-basic">
              <h4 class="sector-h">基础<HintTip text="名称 · 端口 · 运行时" label="基础说明" /></h4>
              <label class="blk" :class="{ 'has-err': fieldErrs.name }" data-f="name">
                <span class="blk-lb">名称<HintTip :text="nameHintText" label="名称说明" /></span>
                <input v-model="form.name" :disabled="!!editing" placeholder="my-blog"
                  :aria-invalid="!!fieldErrs.name" @input="clearFieldErr('name')" />
                <span v-if="fieldErrs.name" class="field-err">{{ fieldErrs.name }}</span>
              </label>

              <label class="blk" :class="{ 'has-err': fieldErrs.port }" data-f="port">
                <span class="blk-lb">监听端口<HintTip :text="fieldHintMap[FIELD_LABELS.port]" label="监听端口说明" /></span>
                <input v-model.number="form.port" type="number" min="1" max="65535" placeholder="3000"
                  :aria-invalid="!!fieldErrs.port" @input="onPortInput" />
                <span v-if="fieldErrs.port" class="field-err">{{ fieldErrs.port }}</span>
              </label>

              <label class="blk" :class="{ 'has-err': fieldErrs.runtime }" data-f="runtime">
                <span class="blk-lb">运行时<HintTip :text="runtimeHintText" label="运行时说明" /></span>
                <select v-model="form.runtime" :aria-invalid="!!fieldErrs.runtime" @change="onRuntimeChange">
                  <option value="" disabled>请选择…</option>
                  <option v-for="r in runtimes" :key="r.key" :value="r.key">{{ r.label }}</option>
                </select>
                <!-- 说明（它是什么 / 何时选 / 构建方式）已收进字段名后的 ⓘ：
                     常驻两三行解释在十个字段的表单里会把输入框挤出首屏。
                     只有「系统包未装」这类不装就起不来的结论必须留在版面上。 -->
                <span v-if="runtimePkgMissing" class="fg-hint is-warn">
                  系统包 {{ curRuntime?.runtime_pkg }} 未装，可到「软件」页安装
                </span>
                <span v-if="fieldErrs.runtime" class="field-err">{{ fieldErrs.runtime }}</span>
              </label>
            </section>

            <!-- ② 进程配置：进程怎么起、以什么身份起、崩了要不要拉起来。 -->
            <section class="sector" id="sec-process">
              <h4 class="sector-h">进程配置<HintTip text="工作目录 · 启动命令 · 运行用户" label="进程配置说明" /></h4>

              <label class="blk full" :class="{ 'has-err': fieldErrs.workdir }" data-f="workdir">
                <span class="blk-lb">工作目录<HintTip :text="workdirHintText" label="工作目录说明" /></span>
                <div class="dir-row">
                  <input v-model="form.workdir" placeholder="/opt/blog（绝对路径，须已存在）"
                    :aria-invalid="!!fieldErrs.workdir" @input="clearFieldErr('workdir')" />
                  <button type="button" class="btn-ghost btn-sm" @click="openWorkdirPicker">
                    <Icon name="folder" :size="13" /> 浏览…
                  </button>
                </div>
                <span v-if="fieldErrs.workdir" class="field-err">{{ fieldErrs.workdir }}</span>
              </label>

              <label class="blk full" :class="{ 'has-err': fieldErrs.exec_start }" data-f="exec_start">
                <span class="blk-lb">启动命令<HintTip :text="execHintText" label="启动命令说明" /></span>
                <div class="dir-row">
                  <input v-model="form.execStart" placeholder="app 或 /opt/blog/app（systemd ExecStart）"
                    :aria-invalid="!!fieldErrs.exec_start" @input="onExecInput" />
                  <button type="button" class="btn-ghost btn-sm" @click="openExecPicker">
                    <Icon name="file" :size="13" /> 浏览…
                  </button>
                </div>
                <div v-if="scriptHints.length" class="script-hints">
                  <button v-for="h in scriptHints" :key="h.name" type="button" class="btn-ghost btn-sm"
                    :title="h.command" @click="form.execStart = h.command; onExecInput()">{{ h.name }}</button>
                </div>
                <span v-if="customKeptOnRuntimeChange" class="fg-hint is-warn">
                  已保留原命令，请确认与运行时匹配。
                </span>
                <span v-if="fieldErrs.exec_start" class="field-err">{{ fieldErrs.exec_start }}</span>
              </label>

              <label class="blk" :class="{ 'has-err': fieldErrs.run_user }" data-f="run_user">
                <span class="blk-lb">运行用户<HintTip :text="fieldHintMap[FIELD_LABELS.runUser]" label="运行用户说明" /></span>
                <div class="user-pick">
                  <input :value="form.runUser" readonly placeholder="自动分配（site-&lt;应用名&gt;）" :aria-invalid="!!fieldErrs.run_user" @click="userOpen = !userOpen" @blur="userOpen = false" />
                  <div v-if="userOpen" class="user-menu">
                    <button v-for="u in userOptions" :key="u.name" type="button" @mousedown.prevent="form.runUser = u.name; clearFieldErr('run_user'); userOpen = false">{{ u.label }}</button>
                  </div>
                </div>
                <span v-if="fieldErrs.run_user" class="field-err">{{ fieldErrs.run_user }}</span>
              </label>

              <label class="chk-row chk-inline">
                <input id="app-restart" v-model="form.autoRestart" type="checkbox" />
                <span>崩溃自动重启<HintTip text="systemd Restart=always：进程异常退出后由 systemd 自动拉起。" label="崩溃自动重启说明" /></span>
              </label>
            </section>

            <!-- ③ 网站托管：托管决定是否装单元运行；域名决定是否建反代站（留空 = 仅内网）。 -->
            <section class="sector" id="sec-hosting">
              <h4 class="sector-h">网站托管<HintTip text="本机直连，无需域名" label="网站托管说明" /></h4>

              <label class="blk" :class="{ 'has-err': fieldErrs.domains }" data-f="domains">
                <span class="blk-lb">域名<HintTip :text="domainsHintText" label="域名说明" /></span>
                <input v-model="form.domains" placeholder="本机访问请留空（直连 127.0.0.1:端口）；对外填 blog.example.com"
                  :aria-invalid="!!fieldErrs.domains" @input="clearFieldErr('domains')" />
                <span v-if="fieldErrs.domains" class="field-err">{{ fieldErrs.domains }}</span>
              </label>

              <label class="chk-row chk-inline">
                <input id="app-env-toggle" v-model="form.enabled" type="checkbox" />
                <span>托管<HintTip text="勾选 = 装单元并运行（绑 0.0.0.0 外网可达）；取消 = 撤站点删单元，保留代码与产物。" label="托管说明" /></span>
              </label>
            </section>

            <!-- ④ 环境变量：刻意做成「键值对列表」而非 textarea ——
                 面板**不加密存储**这些值，一 textarea 反而容易让人误以为可以放密码。 -->
            <section class="sector" id="sec-env">
              <h4 class="sector-h env-h">
                <span class="sector-h-t">环境变量<HintTip text="可选" label="环境变量说明" /></span>
                <button class="btn-ghost btn-sm" @click="addEnvRow"><Icon name="plus" :size="13" /> 添加</button>
              </h4>
              <div class="env-box">
                <p class="env-warn">
                  <Icon name="alert" :size="13" class="ic" />
                  <span>面板<b>不加密</b>存储，<b>请勿放密码 / 密钥</b>；敏感配置请读应用自己的配置文件。</span>
                </p>
                <div v-for="(row, i) in form.env" :key="i" class="env-row" :data-f="'env' + i">
                  <input v-model="row.k" placeholder="键" @input="clearFieldErr(`env${i}`)" />
                  <input v-model="row.v" placeholder="值" @input="clearFieldErr(`env${i}`)" />
                  <button class="btn-ghost btn-sm" :aria-label="`删除第 ${i + 1} 行环境变量`" title="删除该行" @click="removeEnvRow(i)">
                    <Icon name="trash" :size="13" />
                  </button>
                  <span v-if="fieldErrs[`env${i}`]" class="field-err">{{ fieldErrs[`env${i}`] }}</span>
                </div>
              </div>
            </section>
          </div>
        </div>

        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-ghost" @click="modalClose">取消</button>
            <button class="btn-primary" :disabled="saving" @click="save">
              {{ saving ? '保存中…' : (editing ? '保存' : '创建并托管') }}
            </button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <DirectoryPickerDialog :open="pickerOpen" :mode="pickerMode" :initial-path="pickerInitialPath"
      @select="onPick" @cancel="pickerOpen = false" />
</template>

<style scoped>
/* 字段级指引的警示变体：系统包未装这类「不改就起不来」的结论用警告色，
   普通填法提示保持次级色。 */
.fg-hint.is-warn { color: var(--c-warn); }
/* 字段指引不再集中成一块：原「照这个填（共 6 项）」块在 508px 高的弹窗里吃掉 184px
   （行内排版前是 248px），且「运行用户 / 启动命令」两条与该字段自身 hint 逐字重复。
   现已按字段就地挂在输入框下方（.fg-hint），内容仍由 composables/appsFieldGuide.ts
   单一维护。 */
/* package.json scripts 快捷填充按钮：只做填入，不替代手填 */
.script-hints { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
/* 5 个操作按钮必须**单行**：已抽到公共 .col-actions（main.css），此处不再私有重抄 */
/* 字段红框：字段已搬进 .modal-body 的分区，旧的 `.modal > label` 直接子选择器
   随结构重构失效——判据必须指向被检查的那份 DOM，不能留一条恒不命中的死规则。 */
.app-modal .modal-body .blk.has-err input,
.app-modal .modal-body .blk.has-err select { border-color: var(--c-danger); }

/* 通用错误条放进标题行：标题行本身吸顶，这里只管排布（独占第二行），
   不再另起一个 sticky 元素与它互相盖。 */
.app-modal > .modal-head > .form-msg { flex-basis: 100%; margin: 8px 0 0; }
/* .err-bar / .field-err 已提到 main.css 公共规则（此前这里与 SitesView 各抄一份，
   且此处少了抖动动画和图标配色，两条错误条长得不一样） */

/* 环境变量区。整块不再是 .blk：.blk 的 `.modal .blk input` 会给行内输入框带上
   margin-top:6px，把这些框整体推低、与右侧删除按钮错开 13.5px（实测）。 */
.env-box { display: flex; flex-direction: column; gap: 8px; }
/* 「添加」收进段标题右侧（同一行）：段标题已经写着「环境变量 可选」，
   在列表上方再压一行同名小字 + 一个孤零零的按钮，纯属重复占位。 */
.app-modal .modal-body .sector-h.env-h { display: flex; align-items: center; gap: 8px; }
.app-modal .modal-body .sector-h.env-h > .sector-h-t { flex: 1; min-width: 0; }
/* 按钮在 h4 里会继承标题的 700 字重，复位成正文 */
.app-modal .modal-body .sector-h.env-h .btn-sm { font-weight: 400; }
.env-warn {
  display: flex; gap: 6px; align-items: flex-start; margin: 0;
  font-size: var(--fs-12-5); color: var(--c-warn); line-height: 1.55;
}
.env-warn .ic { flex: none; margin-top: 2px; }
/* 两框等宽 + 按钮自有列：align-items:center 让 31px 的图标按钮与 38px 输入框同轴；
   错误另起一行（grid-column 1/-1），此前 flex 不能换行、错误会被挤在按钮旁边。 */
.env-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  gap: 8px; align-items: center; }
.env-row .btn-sm { justify-self: start; }
.env-row .field-err { grid-column: 1 / -1; }

.is-warn { color: var(--c-warn); }

/* ── 应用弹窗：左侧分区导航 + 右部分区滚动 ──────────────────────────────
   与「新增网站」弹窗（SiteFormDialog）同款交互：rail 点按平滑滚到分区、滚动
   反向高亮、出错分区亮红点。派生式样挂在 .app-modal 上，不改站点弹窗的样式域。
   ⚠️ 分区内的字段**不要搬进子组件**：跨列 grid-column 靠本组件 scoped 的 `>`
   选择器，Vue 3.5 不给子组件根节点补父级 data-v，搬走后跨列规则静默全废。 */
.modal.wide.app-modal {
  width: min(1080px, 100%);
  height: min(90vh, 900px);
  max-height: 96vh;
  display: grid;
  grid-template-rows: auto 1fr auto;
  grid-template-columns: 1fr;
  padding: 0;
  /* 公共 .modal-head/.modal-foot 用这两个变量的负值外扩补背景；padding 归零后
     必须同步归零，否则标题行被推出容器、被 overflow:hidden 裁掉。 */
  --modal-py: 0;
  --modal-px: 0;
  overflow: hidden;
}
.modal.wide.app-modal > .modal-head { grid-row: 1; margin: 0; padding: 14px 22px 12px;
  border-bottom: 1px solid var(--c-border); }
.modal.wide.app-modal > .modal-mid { grid-row: 2; display: flex; min-height: 0; }
.modal.wide.app-modal > .modal-foot { grid-row: 3; position: static; margin: 0; padding: 12px 22px;
  background: var(--c-surface-2); border-top: 1px solid var(--c-border); }
.modal.wide.app-modal > .modal-foot .modal-actions { position: static; margin: 0; padding: 0;
  border-top: 0; background: none; }
.app-modal .nav-rail {
  width: 176px; flex: none; overflow-y: auto; border-right: 1px solid var(--c-border);
  padding: 14px 10px; background: var(--c-surface-2);
  display: flex; flex-direction: column; gap: 2px;
}
.app-modal .nav-item {
  position: relative; display: block; width: 100%; text-align: left;
  border: 0; background: none; cursor: pointer;
  padding: 8px 10px; border-radius: var(--radius-xs);
  font: inherit; font-size: var(--fs-13); color: var(--c-text);
}
.app-modal .nav-item:hover { background: var(--c-hover); }
.app-modal .nav-item.active { background: var(--c-primary-soft); color: var(--c-primary); font-weight: 600; }
.app-modal .nav-item.has-err { color: var(--c-danger); }
.app-modal .nav-dot { position: absolute; top: 50%; right: 8px; transform: translateY(-50%);
  width: 6px; height: 6px; border-radius: 50%; background: var(--c-danger); }
.app-modal .modal-body { flex: 1; min-width: 0; min-height: 0; overflow-y: auto;
  position: relative; padding: 18px 22px 8px; }
.app-modal .modal-body .sector { max-width: 900px; margin: 0 auto 22px;
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 18px; row-gap: 14px; align-items: start; }
/* 基础段三列：名称（自适应）/ 监听端口（88px 标签 + 约 100px 数字框）/ 运行时。
   运行时原来独占一行（跨两列但限宽 420），首屏白白多占一行；三项都是建应用时
   必填的东西，同一行扫一眼就齐了。
   剩余宽度按 名称 1 : 运行时 1.15 分配：运行时控件（select + 「系统包未装」整句
   警告）比名称更需要横向空间，名称只是短标识（my-blog / 777hj）。 */
.app-modal .modal-body .sector#sec-basic {
  grid-template-columns: minmax(0, 1fr) 200px minmax(0, 1.15fr);
}
/* 短字段旁的勾选行占同行右列：底对齐后再留 9px，使 20px 的勾选行落在
   38px 输入框的垂直中线上。运行用户、域名两段共用此排法。 */
.app-modal .modal-body .sector > .chk-row.chk-inline {
  grid-column: auto; align-self: end; margin: 0 0 9px; white-space: nowrap;
}
/* 进程配置：工作目录 / 启动命令跨整行；运行用户吃剩余宽 + 崩溃自动重启按内容宽同行。
   此前勾选行独占一整行，运行用户输入框右侧大片留白。 */
.app-modal .modal-body .sector#sec-process {
  grid-template-columns: minmax(0, 1fr) max-content;
}
/* 网站托管：域名（可能多个，吃剩余宽）+ 托管勾选（按内容宽） */
.app-modal .modal-body .sector#sec-hosting {
  grid-template-columns: minmax(0, 1fr) max-content;
}
.app-modal .modal-body .sector + .sector { border-top: 1px solid var(--c-border); padding-top: 20px; }
/* main.css 的 `.modal .blk { margin: 12px 0 }` 是简写：只覆盖 bottom 会让 top
   与 row-gap 叠加成 26px（设计值 14），故整条 margin 归零。 */
.app-modal .modal-body .sector > .blk { margin: 0; }
/* ⭐ 字段名与控件**同一行**：标签固定 88px 左列，控件吃掉剩余宽度。
   此前标签独占一行、控件在下，每个字段多占 24px 高度（七个字段 ≈ 170px）。
   ⚠️ 模板里标签必须包成 .blk-lb：裸文本 + HintTip 在 grid 里会被拆成两个
   item，标签会被挤到第一列、ⓘ 跑到第二列、控件掉到第二行。 */
.app-modal .modal-body .sector > .blk {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  column-gap: 10px;
  row-gap: 4px;
  align-items: center;
}
/* 除标签外的一切（输入框 / dir-row / 补充说明 / 错误）都对齐到控件列 */
.app-modal .modal-body .sector > .blk > :not(.blk-lb) { grid-column: 2; }
.app-modal .modal-body .sector > .blk > .blk-lb {
  display: inline-flex; align-items: center;
  min-width: 0; font-size: var(--fs-13); color: var(--c-text-dim);
}
/* 公共 `.modal .blk input/select` 的 6px 上边距是为「标签在上」留的：
   同行布局里它会把控件压低 6px，与标签基线错开。 */
.app-modal .modal-body .sector > .blk input,
.app-modal .modal-body .sector > .blk select { margin-top: 0; }
.app-modal .modal-body .sector > .blk .dir-row { margin-top: 0; }
/* 运行用户：向下弹的自定义下拉，限高 200px 内部滚动（原生 select 弹层方向/高度
   不受 CSS 控制，会撑到桌面边缘）。输入框继承 .modal .blk input 的公共样式。 */
.user-pick { position: relative; }
.user-pick > input { padding-right: 30px; cursor: pointer; }
.user-pick::after { content: '▾'; position: absolute; right: 12px; top: 10px;
  color: var(--c-text-dim); pointer-events: none; }
.user-menu { position: absolute; left: 0; right: 0; top: calc(100% + 4px); z-index: 20;
  max-height: 200px; overflow-y: auto; padding: 4px; background: var(--c-surface);
  border: 1px solid var(--c-border); border-radius: var(--radius-xs); box-shadow: 0 8px 24px #0003; }
.user-menu button { display: block; width: 100%; padding: 7px 10px; border: 0; border-radius: var(--radius-xs);
  background: transparent; color: var(--c-text); font-size: var(--fs-13); text-align: left; }
.user-menu button:hover { background: var(--c-hover); }
/* 字段级填写指引：12px 次色，紧贴输入框（.blk 是 block，无需额外间距）。
   上边距与 .hint-inline 统一 6px。 */
.fg-hint { display: block; margin-top: 6px; font-size: var(--fs-12); line-height: 1.5; color: var(--c-text-mute); }
.app-modal .modal-body .sector > .blk.full,
.app-modal .modal-body .sector > .chk-row,
.app-modal .modal-body .sector > .hint-note,
.app-modal .modal-body .sector > .env-box { grid-column: 1 / -1; }
/* 网格子项一律由 row-gap 控距：.hint-note 自带 14px 下边距，与 row-gap 叠加成 28px，
   比字段之间的 14px 多一倍，看起来像漏了一个字段。 */
.app-modal .modal-body .sector > .hint-note { margin-bottom: 0; }
.app-modal .modal-body .sector-h { grid-column: 1 / -1; margin: 0; color: var(--c-text);
  font-size: var(--fs-14); font-weight: 700; }
/* 窄窗（横向空间被 rail 吃掉）与矮窗（纵向双层滚动路径太长）：rail 转顶部横向页签 */
@media (max-width: 720px), (max-height: 600px) {
  .modal.wide.app-modal > .modal-mid { flex-direction: column; }
  .app-modal .nav-rail { width: auto; flex: none; flex-direction: row; overflow-x: auto;
    border-right: 0; border-bottom: 1px solid var(--c-border); padding: 8px 10px; }
  .app-modal .nav-item { width: auto; white-space: nowrap; padding: 6px 12px; }
  .app-modal .modal-body .sector { grid-template-columns: 1fr; }
  /* 带 id 的多列规则特异性更高：必须逐段单独覆盖，否则窄屏仍是多列 */
  .app-modal .modal-body .sector#sec-basic,
  .app-modal .modal-body .sector#sec-process,
  .app-modal .modal-body .sector#sec-hosting { grid-template-columns: 1fr; }
  /* 单列时勾选行是独立一行，回到常规对齐（贴底 + 9px 会显得黏在上一字段下面） */
  .app-modal .modal-body .sector > .chk-row.chk-inline { align-self: start; margin: 0; }
  /* 单列时端口不必拉满整行：整块 220px = 88px 标签 + 约 120px 数字框 */
  .app-modal .modal-body .sector#sec-basic > [data-f="port"] { max-width: 220px; }
}
</style>
