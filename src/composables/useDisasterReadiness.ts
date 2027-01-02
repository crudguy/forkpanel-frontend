/**
 * 灾备清单的折叠态与命令复制（从 BackupsView 抽出）。
 *
 * 纯数据在 `disasterReadiness.ts`，这里只保留**交互状态**：整卡折叠、每步命令
 * 折叠、复制到剪贴板。复制失败必须说出来——静默失败会让人以为密钥副本已经存好了。
 */
import { ref } from 'vue'
import { toast } from '@/composables/useToast'
import { copyText } from './systemClipboard'
import { DR_STEPS, loadDrExpanded, saveDrExpanded, stepCopyText } from '@/composables/disasterReadiness'

export function useDisasterReadiness() {
  /**
   * 灾备卡可折叠，但**默认展开**：这是"重装后能不能救回来"的安全提示，
   * 首次进页面必须看见；只有用户主动收起才写入 localStorage，刷新后保持。
   * 收起时卡片头仍保留红色底 + 「重装前必做」徽章 + 摘要，不会整块消失。
   */
  const drExpanded = ref(loadDrExpanded())
  function toggleDr() {
    drExpanded.value = !drExpanded.value
    saveDrExpanded(drExpanded.value)
  }

  /** 灾备清单里的命令块默认收起：三步合计 213px，全展开时灾备卡占掉 72% 视口，
   *  把「新建备份计划」挤出首屏。要点（标题 + 一句后果）始终可见，命令按需展开，
   *  「复制命令」不受折叠影响——要执行的人一步复制，不执行的人不必滚过两屏命令。 */
  const cmdOpen = ref<Record<string, boolean>>({})
  function toggleCmds(id: string) {
    cmdOpen.value = { ...cmdOpen.value, [id]: !cmdOpen.value[id] }
  }

  /**
   * 灾备清单：只复制命令文本，面板不下发密钥本体。
   * 复制失败必须说出来——静默失败会让人以为密钥副本已经存好了。
   */
  async function copyStep(stepId: string) {
    const step = DR_STEPS.find((s) => s.id === stepId)
    if (!step) return
    const text = stepCopyText(step)
    if (!text) return
    if (!(await copyText(text))) {
      toast('浏览器不允许自动复制，请手动选中命令复制', 'warn')
      return
    }
    toast('命令已复制，请在服务器上粘贴执行')
  }

  return { drExpanded, cmdOpen, toggleDr, toggleCmds, copyStep }
}
