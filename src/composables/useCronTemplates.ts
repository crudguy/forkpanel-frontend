/**
 * 计划任务「模板」域（从 CronView 抽离）。
 *
 * 模板 = 「新建任务的预置字段」，不是「任务本体」。三条设计前提：
 * 1. **只填充、不绑定**：选中模板后字段灌进新建表单，之后随便改；模板与建出来的
 *    任务之间没有任何关联，删模板不影响已建任务（后端无外键，见迁移 037）。
 * 2. **不填充名称**：任务名在系统里唯一（落库即 crontab 标识），照模板名字填
 *    第二次就会撞重名。所以命中模板后清空名称并聚焦，由用户给这一次起名。
 * 3. **模板取不到/为空都要能手动建**：`templates` 为空时整条模板栏不渲染，
 *    新建表单与「没有模板功能」时完全一致。
 */
import { computed, nextTick, ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useModal } from '@/composables/useModal'
import { toast } from '@/composables/useToast'

export interface CronTemplate {
  id: number; name: string; description: string
  expr: string; command: string; user: string
  timeout_sec: number; webhook_url: string | null
  created_at: number; updated_at: number
}

/** 模板会填充的新建表单字段；其余字段由 `emptyForm()` 提供默认值。 */
export interface CronTemplateTarget {
  name: string
  expr: string
  command: string
  user: string
  timeout_sec: number
  webhook_url: string
}

/** 模板编辑表单（管理弹窗内）。 */
export interface CronTemplateForm {
  name: string; description: string; expr: string; command: string
  user: string; timeout_sec: number; webhook_url: string
}

const emptyTplForm = (): CronTemplateForm => ({
  name: '', description: '', expr: '', command: '',
  user: 'root', timeout_sec: 1800, webhook_url: '',
})

export function useCronTemplates<F extends CronTemplateTarget>(opts: {
  /** 新建任务表单：选中模板时被整体覆盖（名称仍留空） */
  form: Ref<F>
  /** 新建表单的页面级错误：填充模板后清掉旧错误 */
  formErr: Ref<string>
  /** 生成一份全新的空表单（避免把编辑中的残值带进来） */
  emptyForm: () => F
  /** 填充后把焦点落到名称框（唯一缺的就是名字） */
  focusName: () => void
}) {
  const templates = ref<CronTemplate[]>([])
  const tplPick = ref('')
  const tplNote = ref('')

  async function loadTemplates() {
    // 模板是「锦上添花」：拉取失败不该把整页打成错误态（新建任务本身还能用）。
    // 静默降级为「没有模板」，只在控制台留痕。
    try {
      templates.value = await api.get<CronTemplate[]>(API.cron.templates())
    } catch (e) {
      templates.value = []
      console.warn('[cron] 任务模板加载失败，已降级为手动创建：', errorText(e))
    }
  }

  function applyTemplate() {
    const t = templates.value.find(x => String(x.id) === tplPick.value)
    if (!t) { tplNote.value = ''; return }
    opts.form.value = {
      ...opts.emptyForm(),
      // 名称刻意留空：任务名唯一，沿用模板名必然撞重名
      name: '',
      expr: t.expr,
      command: t.command,
      user: t.user || 'root',
      timeout_sec: t.timeout_sec || 1800,
      webhook_url: t.webhook_url ?? '',
    }
    opts.formErr.value = ''
    tplNote.value = `已按「${t.name}」填充${t.description ? `（${t.description}）` : ''}，请填写任务名称`
    // 焦点落到名称框：填充后唯一缺的就是名字。等一次 DOM 更新再聚焦，
    // 不依赖 requestAnimationFrame（单测环境没有它）。
    void nextTick(() => opts.focusName())
  }

  // ── 模板管理弹窗：列出 / 新建 / 编辑 / 删除 ──
  const tplOpen = ref(false)
  const tplBox = ref<HTMLElement | null>(null)
  const tplErr = ref('')
  /** 模板表单的字段级校验错误：就近显示在对应输入框下方；tplErr 只留给服务端错误。 */
  const tplErrs = ref<Partial<Record<'name' | 'description' | 'expr' | 'command' | 'timeout', string>>>({})
  const tplBusy = ref(false)
  /** 正在编辑的模板 id；null = 新建态 */
  const tplEditing = ref<number | null>(null)
  const tplForm = ref<CronTemplateForm>(emptyTplForm())
  const tplDel = ref<CronTemplate | null>(null)

  function resetTplForm() {
    tplEditing.value = null
    tplForm.value = emptyTplForm()
    tplErr.value = ''
    tplErrs.value = {}
  }

  function openTplManager() {
    tplOpen.value = true
    resetTplForm()
    loadTemplates()
  }
  function closeTplManager() {
    tplOpen.value = false
    tplDel.value = null
    resetTplForm()
  }
  const { close: closeTplModal } = useModal(() => tplOpen.value, tplBox, closeTplManager)

  function editTemplate(t: CronTemplate) {
    tplEditing.value = t.id
    tplForm.value = {
      name: t.name, description: t.description, expr: t.expr, command: t.command,
      user: t.user, timeout_sec: t.timeout_sec, webhook_url: t.webhook_url ?? '',
    }
    tplErr.value = ''
    tplErrs.value = {}
  }

  const tplNameIssue = computed(() => {
    const v = tplForm.value.name.trim()
    if (!v) return null
    return v.length > 64 ? '模板名最多 64 个字符' : null
  })

  async function saveTemplate() {
    tplErr.value = ''; tplErrs.value = {}
    // 前置校验与后端同口径：名称/表达式/命令必填，超时 1~604800
    // 规则原样保留，文案就近挂到各自输入框下方。
    const name = tplForm.value.name.trim()
    if (!name) { tplErrs.value = { name: '请填写模板名' }; return }
    if (name.length > 64) { tplErrs.value = { name: '模板名最多 64 个字符' }; return }
    if (tplForm.value.description.length > 200) {
      tplErrs.value = { description: '说明最多 200 个字符' }; return
    }
    if (!tplForm.value.expr.trim()) { tplErrs.value = { expr: '请填写 cron 表达式' }; return }
    if (!tplForm.value.command.trim()) { tplErrs.value = { command: '请填写命令' }; return }
    const to = Number(tplForm.value.timeout_sec)
    if (!Number.isFinite(to) || to < 1 || to > 604800) {
      tplErrs.value = { timeout: '超时需为 1-604800 之间的整数（秒）' }
      return
    }
    tplBusy.value = true
    const body = {
      name, description: tplForm.value.description.trim(),
      expr: tplForm.value.expr.trim(), command: tplForm.value.command,
      user: tplForm.value.user.trim() || 'root',
      timeout_sec: to,
      webhook_url: tplForm.value.webhook_url.trim(),
    }
    try {
      if (tplEditing.value == null) {
        await api.post(API.cron.templates(), body)
        toast(`已创建模板「${name}」`)
      } else {
        await api.put(API.cron.template(tplEditing.value), body)
        toast(`已保存模板「${name}」`)
      }
      resetTplForm()
      await loadTemplates()
      // 选择框里的旧选项可能已被改名/删除，重置避免指向不存在的 id
      if (tplPick.value && !templates.value.some(t => String(t.id) === tplPick.value)) tplPick.value = ''
    } catch (e) { tplErr.value = errorText(e) }
    finally { tplBusy.value = false }
  }

  async function deleteTemplate() {
    if (!tplDel.value) return
    const t = tplDel.value
    tplDel.value = null
    tplErr.value = ''
    try {
      await api.del(API.cron.template(t.id))
      toast(`已删除模板「${t.name}」`)
      if (tplEditing.value === t.id) resetTplForm()
      if (tplPick.value === String(t.id)) { tplPick.value = ''; tplNote.value = '' }
      await loadTemplates()
    } catch (e) { tplErr.value = errorText(e) }
  }

  return {
    templates, tplPick, tplNote,
    loadTemplates, applyTemplate,
    tplOpen, tplBox, tplErr, tplErrs, tplBusy, tplEditing, tplForm, tplDel,
    resetTplForm, openTplManager, closeTplManager, editTemplate,
    tplNameIssue, saveTemplate, deleteTemplate, closeTplModal,
  }
}
