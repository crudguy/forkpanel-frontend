/**
 * 计划任务的提交动作：手动执行一次 + Webhook 探测 / 触发（从 CronView.vue 抽离）。
 *
 * 三者共用同一组反馈状态：页面级 `error`（失败）与 `note`（成功提示）、各自独立的
 * busy 门控；`runNow` 还额外把任务 id 交给视图渲染真链接。
 *
 * 与 useBackupPlans 同款边界——视图持有要 v-model 的表单 ref，这里只通过只读的
 * `webhookUrl()` 取值；`reload` 由视图注入（load 里读能力位，守卫钉在视图里）。
 */
import { ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { toast } from '@/composables/useToast'

export interface CronActionsDeps<J extends { id: string }> {
  /** 页面级错误条（失败落这里） */
  error: Ref<string>
  /** 成功提示条（只留纯文本；跳转链接由视图按 lastTaskId 渲染） */
  note: Ref<string>
  /** 当前新建表单里的 Webhook 地址（只读，视图的 form ref 不交出来） */
  webhookUrl: () => string
  /** 执行成功后重拉列表（视图的 load，含能力位门控） */
  reload: () => void | Promise<void>
}

export function useCronActions<J extends { id: string }>({
  error, note, webhookUrl, reload,
}: CronActionsDeps<J>) {
  // 手动触发一次：后端把它排进任务队列并立刻返回 task_id，
  // 不在请求里等脚本跑完（脚本可能跑几分钟，HTTP 请求等不起）。
  const runBusy = ref<string | null>(null)
  /** 刚提交执行得到的任务 id：提示条里要给它一个真链接（连同状态徽标一起显示）。 */
  const lastTaskId = ref<number | null>(null)

  async function runNow(j: J) {
    runBusy.value = j.id; error.value = ''; note.value = ''; lastTaskId.value = null
    try {
      const r = await api.post<{ task_id: number; created: boolean }>(API.cron.run(j.id), {})
      // note 只留纯文本部分；跳转链接放模板里（纯文本串里的"任务中心"用户点不了）
      note.value = `已提交执行「${j.id}」（任务 #${r.task_id}）`
      lastTaskId.value = r.task_id
      reload()
    } catch (e) { error.value = errorText(e) }
    finally { runBusy.value = null }
  }

  // ── Webhook 测试 / 触发（cron.webhook/test + cron/jobs/{id}/webhook）──
  const webhookBusy = ref(false)
  async function testWebhook() {
    // trim 在这里做（与视图原口径一致）：deps 给的是表单原值，空格不能当成有效地址
    const url = webhookUrl().trim()
    if (!url) return
    webhookBusy.value = true; error.value = ''; note.value = ''
    try {
      await api.post(API.cron.webhookTest(), { url })
      note.value = `Webhook「${url}」探测成功`
      toast('Webhook 探测成功')
    } catch (e) { error.value = errorText(e) }
    finally { webhookBusy.value = false }
  }

  const trigBusy = ref<string | null>(null)
  async function triggerWebhook(j: J) {
    trigBusy.value = j.id; error.value = ''; note.value = ''
    try {
      await api.post(API.cron.webhookTrigger(j.id), {})
      note.value = `已向任务「${j.id}」配置的 Webhook 发送测试事件`
      toast('已触发 Webhook')
    } catch (e) { error.value = errorText(e) }
    finally { trigBusy.value = null }
  }

  return {
    runBusy, lastTaskId, runNow,
    webhookBusy, testWebhook,
    trigBusy, triggerWebhook,
  }
}
