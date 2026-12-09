/**
 * 备份计划的「新建 / 编辑 / 执行 / 删除 / 远端自检」。
 *
 * 从 BackupsView 抽出的是**一组提交动作**：它们共用表单、编辑态、删除确认态与
 * 页面错误条，且都遵循同一条纪律——远端副本必须同时开启静态加密（后端 400 同口径）。
 * 视图仍持有 `form` / `editPlan` / `delPlan` 这些 ref（模板里要 v-model 它们），
 * composable 只提供动作与派生文案，避免解构出的 ref 在模板里写不进去。
 */
import { computed, watch, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { scheduleDescription } from '@/composables/backupSchedule'
import { toast } from '@/composables/useToast'
import {
  newPlanForm, remotePayload, type EditPlanState, type Plan, type PlanForm,
} from '@/composables/backupModel'

export interface BackupPlansDeps {
  form: Ref<PlanForm>
  editPlan: Ref<EditPlanState | null>
  delPlan: Ref<Plan | null>
  delErr: Ref<string>
  error: Ref<string>
  busy: Ref<boolean>
  /** 提交成功后重新拉列表（视图提供，避免 composable 直接碰列表状态） */
  reload: () => Promise<void>
}

export function useBackupPlans(deps: BackupPlansDeps) {
  const { form, editPlan, delPlan, delErr, error, busy, reload } = deps

  /** 切换类型时重置目标：否则从"站点"切到"数据库"会带着旧站点名，
   *  下拉框显示为空、提交时却把站点名当连接名发出去。 */
  watch(() => form.value.kind, (k) => {
    form.value.target = k === 'panel' ? 'panel' : ''
  })

  /** 表单下方的白话摘要：让「每天 03:00」可见，不必读懂表达式。 */
  const createScheduleText = computed(() => scheduleDescription(form.value.cron_expr))
  const editScheduleText = computed(() => editPlan.value ? scheduleDescription(editPlan.value.cron) : '')
  /**
   * 新建 / 编辑两个宽气泡的纯文本版：与气泡 slot 里的文案逐字一致。
   * 宽气泡同时给 text：HintTip 的渲染门控目前只看 text prop，只传 slot 气泡不会渲染。
   */
  const createScheduleTip = computed(() => `${createScheduleText.value}。产物保存在面板备份目录下；开启远端副本时必须同时开启静态加密，否则后端会拒绝。`)
  const editScheduleTip = computed(() => `${editScheduleText.value}。改执行时间 / 启用立即生效，历史产物关联不变；远端副本与计划字段一次保存。`)

  // ── 计划编辑（审计 F15）：cron/保留份数/加密/启停 + 远端副本一次改完。
  // 后端 PatchReq 本来就同时收这两组字段；拆成两个入口要来回切卡片，且
  // 「先取消加密、再开远端」在旧的两步流程里用旧 encrypt 校验，提示对不上。
  function openEditPlan(p: Plan) {
    error.value = ''
    const k = p.remote_kind === 'webdav' || p.remote_kind === 's3' ? p.remote_kind : ''
    editPlan.value = {
      plan: p,
      cron: p.cron_expr ?? '', keep: p.keep_count,
      encrypt: p.encrypt, enabled: p.enabled, dest: p.dest_dir,
      remote: {
        kind: k,
        url: p.remote_url ?? '',
        bucket: p.remote_bucket ?? '',
        prefix: p.remote_prefix ?? '',
        region: p.remote_region ?? '',
        user: p.remote_user ?? '',
        secret: '', // 永不回显；留空 = 沿用已存凭据
      },
    }
  }

  async function saveEditPlan() {
    const e = editPlan.value; if (!e) return
    // P2：保留份数 JS 校验
    const kc = Number(e.keep)
    if (!Number.isInteger(kc) || kc < 1 || kc > 365) {
      error.value = '保留份数需为 1-365 之间的整数'
      return
    }
    // 与创建同一条纪律：远端副本必须加密。后端也用**本次提交的 encrypt**校验
    // （require_encryption_for_remote），所以这里拦下的提示与后端 400 语义一致。
    if (e.remote.kind && !e.encrypt) {
      error.value = '开启远端副本时必须勾选「静态加密」：明文备份会落到第三方存储（S3 / WebDAV）'
      return
    }
    busy.value = true; error.value = ''
    try {
      await api.patch(API.backups.patch(e.plan.id), {
        // cron：Some("") = 清空（仅手动执行）；表单已回填现值，只改想要的字段即可
        cron_expr: e.cron.trim(),
        keep_count: kc,
        encrypt: e.encrypt,
        enabled: e.enabled,
        dest_dir: e.dest.trim() || undefined, // 留空 = 不改目标目录
        // 计划字段与远端副本一次提交：后端 PatchReq 原生支持，且用本次的 encrypt
        // 校验远端加密要求（旧的两步流程会用改前的 encrypt，提示对不上）。
        remote: remotePayload(e.remote),
      })
      toast(`已更新计划 #${e.plan.id}（含远端配置）`)
      editPlan.value = null
      await reload()
    } catch (err) { error.value = errorText(err) }
    finally { busy.value = false }
  }

  async function create() {
    busy.value = true; error.value = ''
    // P2：保留份数 JS 校验（HTML min/max 可被绕过）
    const kc = Number(form.value.keep_count)
    if (!Number.isInteger(kc) || kc < 1 || kc > 365) {
      error.value = '保留份数需为 1-365 之间的整数'
      busy.value = false
      return
    }
    // 远端副本必须加密。后端同样会拒（400），这里提前拦只是为了给出可操作的提示，
    // 而不是让用户提交后看到一句错误码文案。
    if (form.value.remote.kind && !form.value.encrypt) {
      error.value = '开启远端副本时必须勾选「静态加密」：明文备份会落到第三方存储（S3 / WebDAV），bucket 误公开即整库外泄'
      busy.value = false
      return
    }
    try {
      await api.post(API.backups.create(), {
        kind: form.value.kind,
        target: form.value.kind === 'panel' ? 'panel' : form.value.target.trim(),
        dest_dir: form.value.dest_dir.trim() || 'plans',
        cron_expr: form.value.cron_expr.trim() || undefined,
        keep_count: kc,
        encrypt: form.value.encrypt,
        remote: remotePayload(form.value.remote),
      })
      form.value = newPlanForm()
      await reload()
    } catch (e) { error.value = errorText(e) }
    finally { busy.value = false }
  }

  /**
   * 连接自检（编辑面板内）。测的正是**当前编辑态**的远端配置：后端优先用本次
   * 传入的 remote_secret，没重输则回退到该计划已存凭据（plan_id），因此
   * "改了 URL 没重输密码"也能直接测。后端真的 PUT 探针对象再删掉。
   */
  async function testRemote() {
    const e = editPlan.value; if (!e) return
    busy.value = true; error.value = ''
    try {
      const r = await api.post<{ ok: boolean; probe_url: string }>(API.backups.testRemote(), {
        plan_id: e.plan.id,
        remote: remotePayload(e.remote),
      })
      toast(`远端可用：探针对象 ${r.probe_url} 已上传并删除`)
    } catch (err) {
      error.value = `远端连接失败：${errorText(err)}`
    } finally { busy.value = false }
  }

  async function runPlan(p: Plan) {
    busy.value = true; error.value = ''
    try {
      const r = await api.post<{ task_id: number }>(API.backups.run(p.id), {})
      toast(`已提交备份任务 #${r.task_id}（在任务中心可见）；稍后点「产物」查看`)
    } catch (e) { error.value = errorText(e) }
    finally { busy.value = false; await reload() }
  }

  // 删除确认框自己的错误位：写页面级 error 会被遮罩挡在后面，弹窗看着像没反应
  async function del(p: Plan) {
    busy.value = true; error.value = ''; delErr.value = ''
    try { await api.del(API.backups.remove(p.id)); delPlan.value = null; await reload() }
    catch (e) { delErr.value = errorText(e) }
    finally { busy.value = false }
  }

  return {
    createScheduleText, editScheduleText, createScheduleTip, editScheduleTip,
    openEditPlan, saveEditPlan, create, testRemote, runPlan, del,
  }
}
