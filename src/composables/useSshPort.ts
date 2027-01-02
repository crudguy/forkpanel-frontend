/**
 * 安全中心「SSH 端口」分区（从 SecurityView 抽离）。
 *
 * 三件容易做错的事：
 *  1. 端口现状读的是 sshd 配置文件，失败**只标本分区**——不能把整页打成错误态，
 *     也不能因为基线扫描挂了就把端口区一起藏起来；
 *  2. 改端口是能把自己锁在门外的操作（防火墙只放旧端口），所以要求输入确认词、
 *     并可选择保留旧端口；确认词错误就近显示在输入框下方，不往弹窗底部堆；
 *  3. 提交失败必须**留在弹窗里**：关掉弹窗＝用户在看不到原因的情况下
 *     连修改入口也失去了。
 */
import { ref, computed, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { toast } from '@/composables/useToast'
import { useModal } from '@/composables/useModal'
import {
  SSH_PORT_CONFIRM_WORD, validatePortInput, canSubmit, changeMessage,
  type SshPortState, type SshPortChange,
} from '@/composables/sshPort'

export interface SshPortDeps {
  /** 全页共享的动作锁（端口 / 基线修复 / MFA 共用一把，避免并发动作互相穿插） */
  acting: Ref<boolean>
}

export function useSshPort(deps: SshPortDeps) {
  // 端口现状单独用一个 ref：它读的是 sshd 配置文件，与基线扫描失败互不牵连
  const sshPort = ref<SshPortState | null>(null)
  const sshPortErr = ref('')
  const editingPort = ref(false)
  const portInput = ref('')
  const portConfirm = ref('')
  // 白名单模型默认不保留旧端口：改端口 = 放行新端口 + 删除旧端口放行。
  // 需要临时回退通道时由用户显式勾选，不能默认多开一个可访问入口。
  const keepOld = ref(false)
  /** 弹窗内的错误位：页面级 error 会被 .mask 挡住 */
  const portDialogErr = ref('')
  /** 确认词校验错误：显示在确认输入框下方，底部条只留给服务端错误 */
  const confirmErr = ref('')
  const portBox = ref<HTMLElement | null>(null)
  const { close: closePort } = useModal(
    () => editingPort.value, portBox,
    () => { editingPort.value = false; portDialogErr.value = ''; confirmErr.value = '' },
  )

  const portInvalid = computed(() => {
    if (!editingPort.value) return ''
    return validatePortInput(
      portInput.value,
      sshPort.value?.effective ?? null,
      sshPort.value?.configured ?? [],
      keepOld.value,
    )
  })
  const portSubmittable = computed(() => canSubmit(
    portInput.value,
    sshPort.value?.effective ?? null,
    portConfirm.value,
    sshPort.value?.configured ?? [],
    keepOld.value,
  ))

  async function loadSshPort() {
    sshPortErr.value = ''
    try {
      sshPort.value = await api.get<SshPortState>(API.security.sshPort())
    }
    // 单独失败只标这一块，不让整页进入错误态
    catch (e) { sshPortErr.value = errorText(e) }
  }

  function askEditPort() {
    portInput.value = String(sshPort.value?.effective ?? 22)
    portConfirm.value = ''
    portDialogErr.value = ''; confirmErr.value = ''
    keepOld.value = false
    editingPort.value = true
  }

  async function submitPort() {
    const msg = validatePortInput(
      portInput.value,
      sshPort.value?.effective ?? null,
      sshPort.value?.configured ?? [],
      keepOld.value,
    )
    // 端口错误由 portInvalid 就近显示，不再往弹窗底部堆同一句话
    if (msg) return
    if (portConfirm.value.trim() !== SSH_PORT_CONFIRM_WORD) {
      confirmErr.value = `请输入确认词「${SSH_PORT_CONFIRM_WORD}」`
      return
    }
    confirmErr.value = ''
    portDialogErr.value = ''
    deps.acting.value = true
    try {
      const r = await api.put<SshPortChange>(API.security.sshPort(), {
        port: Number(portInput.value.trim()),
        keep_old: keepOld.value,
        confirm_token: portConfirm.value.trim(),
      })
      toast(changeMessage(r))
      editingPort.value = false
      await loadSshPort()
    }
    // 失败留在弹窗里：端口被占用之类的错误必须让用户在还能改输入的地方看到
    catch (e) { portDialogErr.value = errorText(e) }
    finally { deps.acting.value = false }
  }

  return {
    sshPort, sshPortErr, editingPort, portInput, portConfirm, keepOld,
    portDialogErr, confirmErr, portBox,
    portInvalid, portSubmittable,
    loadSshPort, askEditPort, submitPort, closePort,
  }
}
