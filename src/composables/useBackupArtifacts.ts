/**
 * 备份产物：本地产物列表 + 远端副本清单 + 恢复确认。
 *
 * 从 BackupsView 抽出的边界是「一个计划打开后，用户能对产物做什么」：
 * 看列表、下载、核对远端、发起恢复。视图只保留「当前打开哪个计划」的按钮接线。
 *
 * 两条容易静默出错的语义在这里钉住：
 *  - 切换计划后，在途的产物 / 远端清单响应必须失效，否则 A 的清单会写进 B；
 *  - 面板库（kind=panel）不支持在线恢复——诚实给出离线步骤，不给假按钮。
 */
import { computed, ref, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { toast } from '@/composables/useToast'
import { copyText } from './systemClipboard'
import { useTableControls, type SortColumn } from '@/composables/useTableControls'
import { restoreKeyHint } from '@/composables/disasterReadiness'
import type { Artifact, Plan } from '@/composables/backupModel'

export interface BackupArtifactDeps {
  error: Ref<string>
  busy: Ref<boolean>
  /** 当前选中的产物名（模板 v-model 绑定，故由视图持有） */
  selName: Ref<string>
}

export function useBackupArtifacts({ error, busy, selName }: BackupArtifactDeps) {
  const curArtifacts = ref<{ plan: Plan; items: Artifact[] } | null>(null)
  // ── 产物明细表（弹窗内）：分页 + 排序 ──
  // 弹窗可能为空（items=[]），组合式要的是全量数组 ref，故先归一再切片。
  const artifactRows = computed(() => curArtifacts.value?.items ?? [])
  // 恢复/下载通常针对最新一份：时间倒序把最新产物置顶（与 selName 默认取最新一致）。
  const artSortCols: SortColumn<Artifact>[] = [
    { key: 'name', dir: 'asc', compare: (a, b) => (a.name ?? '').localeCompare(b.name ?? '') },
    { key: 'size', dir: 'desc', compare: (a, b) => (a.size ?? 0) - (b.size ?? 0) },
    { key: 'mtime', dir: 'desc', compare: (a, b) => (a.mtime ?? 0) - (b.mtime ?? 0) },
  ]
  const {
    size: artSize, page: artPage, pageCount: artPageCount, pageRows: artRows,
    total: artTotal, sortDir: artSortDir, toggleSort: artToggleSort,
    changeSize: artChangeSize, gotoPage: artGotoPage, isSorted: artIsSorted,
  } = useTableControls<Artifact>({
    rows: artifactRows, defaultSize: 100, defaultSort: { key: 'mtime', dir: 'desc' }, columns: artSortCols,
    persistKey: 'backups.cur',
  })

  function artifactDownloadUrl(planId: number, name: string) { return API.backups.artifactDownload(planId, name) }

  /** 远端副本清单（null = 未展开；[] = 已展开但远端为空） */
  const remoteItems = ref<string[] | null>(null)
  const remoteList = computed(() => remoteItems.value ?? [])
  const remoteSortCols: SortColumn<string>[] = [
    { key: 'name', dir: 'asc', compare: (a, b) => a.localeCompare(b) },
  ]
  const {
    size: remoteSize, page: remotePage, pageCount: remotePageCount, pageRows: remoteRows,
    total: remoteTotal, sortDir: remoteSortDir, toggleSort: remoteToggleSort,
    changeSize: remoteChangeSize, gotoPage: remoteGotoPage, isSorted: remoteIsSorted,
  } = useTableControls<string>({
    rows: remoteList, defaultSize: 100, defaultSort: { key: 'name', dir: 'asc' }, columns: remoteSortCols,
    persistKey: 'backups.remote',
  })
  const remoteError = ref('')
  const remoteLoading = ref(false)
  // 切换计划 / 关闭产物卡片后，在途的远端清单响应必须失效，否则 A 的清单会写进 B
  let remoteSeq = 0
  function invalidateRemote() { ++remoteSeq; remoteLoading.value = false }
  async function loadRemote(plan: Plan) {
    const seq = ++remoteSeq
    remoteLoading.value = true
    remoteError.value = ''
    try {
      const r = await api.get<{ items: string[] }>(API.backups.remoteArtifacts(plan.id))
      if (seq !== remoteSeq) return
      remoteItems.value = r.items ?? []
    } catch (e) {
      if (seq !== remoteSeq) return
      // 远端不可达要如实说：此时"看不到清单"不等于"远端没有备份"
      remoteError.value = errorText(e)
      remoteItems.value = []
    } finally {
      if (seq === remoteSeq) remoteLoading.value = false
    }
  }

  /** 待确认恢复的产物（审计 U5：window.prompt → ConfirmDialog 确认词模式） */
  const restoreConfirm = ref<{ plan: Plan; name: string; fromRemote: boolean } | null>(null)
  /** 恢复前把「密钥对不对」讲清楚：只认产物后缀，不认计划配置（改过配置后老产物形态可能不同） */
  const restoreKeyWarn = computed(() =>
    restoreConfirm.value
      ? restoreKeyHint(restoreConfirm.value.name, restoreConfirm.value.plan.kind)
      : null
  )
  /**
   * 面板库恢复的离线指引（`kind=panel` 不支持在线恢复，后端诚实 501）。
   *
   * 用常驻弹窗而非 toast：这里面有三条**顺序不能错**的命令和一条"别做什么"的红线，
   * toast 几秒就消失，用户抄到一半没了——而抄错顺序（比如先建了密钥）会让现场
   * 看起来像"产物损坏"，把排查引到完全错误的方向。
   */
  const panelRestoreHint = ref<{ name: string } | null>(null)
  const PANEL_RESTORE_CMDS = [
    'sudo systemctl stop panel',
    'sudo panel key check /mnt/usb/forkpanel-master.key',
    'sudo panel restore-db <产物路径>',
  ]

  function askRestore(plan: Plan, name: string, fromRemote = false) {
    error.value = ''
    // panel 库是面板自身运行中的库：在线覆盖会损坏 SQLite WAL —— 诚实拒绝，不给假按钮
    if (plan.kind === 'panel') {
      panelRestoreHint.value = { name }
      return
    }
    restoreConfirm.value = { plan, name, fromRemote }
  }

  async function copyPanelRestore() {
    if (!(await copyText(PANEL_RESTORE_CMDS.join('\n')))) {
      toast('浏览器不允许自动复制，请手动选中命令复制', 'warn')
      return
    }
    toast('命令已复制，请在服务器上按顺序执行')
  }

  async function restoreFrom() {
    const rc = restoreConfirm.value
    if (!rc) return
    const { plan, name } = rc

    busy.value = true
    try {
      const r = await api.post<{ task_id: string }>(API.backups.restore(plan.id), {
        artifact: name,
        confirm_token: '覆盖恢复',
        // 远端恢复：后端会先按名字把对象拉回临时文件，再走同一条恢复流程
        ...(rc.fromRemote ? { from_remote: true } : {}),
      })
      toast(`恢复任务已提交（${r.task_id}）。可在「任务中心」查看进度；如需回滚，任务详情里的 output_path 指向恢复前的快照。`)
      restoreConfirm.value = null
    } catch (e) {
      // 失败也要关框：ConfirmDialog 在 emit 前已清空确认词，若继续开着，错误又被遮罩
      // 挡住，用户只会看到「点了没反应」。改为关框 + 全局 toast。
      restoreConfirm.value = null
      toast(`恢复失败：${errorText(e)}`, 'err')
    } finally {
      busy.value = false
    }
  }

  let artifactsSeq = 0
  async function showArtifacts(p: Plan) {
    error.value = ''
    // 切换计划时先清空上一次选中的产物名，避免 A 计划的选择串进 B 计划（selName 全局复用）。
    // 拿到清单后默认选中 mtime 最新的一份：下拉框、恢复目标与界面默认排序（mtime 倒序）
    // 三处一致，未选状态不再出现「下拉显示请选择、按钮却恢复了另一份」的误恢复口径。
    selName.value = ''
    const seq = ++artifactsSeq
    try {
      const items = await api.get<Artifact[]>(API.backups.artifacts(p.id))
      if (seq !== artifactsSeq) return   // 已切到别的计划，丢弃本次产物清单
      const list = items ?? []
      curArtifacts.value = { plan: p, items: list }
      selName.value = list.reduce<Artifact | null>(
        (a, b) => (!a || (b.mtime ?? 0) > (a.mtime ?? 0) ? b : a), null,
      )?.name ?? ''
      // 换计划时远端清单必须归零：留着上一份清单会让人以为 B 计划在远端有产物
      invalidateRemote()
      remoteItems.value = null
      remoteError.value = ''
    } catch (e) { if (seq === artifactsSeq) error.value = errorText(e) }
  }

  /** 关闭产物卡片：在途响应一并失效。 */
  function closeArtifacts() {
    invalidateRemote()
    curArtifacts.value = null
  }

  /** 收起远端清单：同样要让在途响应失效。 */
  function closeRemote() {
    invalidateRemote()
    remoteItems.value = null
  }

  function cancelRestore() { restoreConfirm.value = null }
  function closePanelHint() { panelRestoreHint.value = null }

  return {
    curArtifacts, artifactDownloadUrl,
    artSize, artPage, artPageCount, artRows, artTotal, artSortDir,
    artToggleSort, artChangeSize, artGotoPage, artIsSorted,
    remoteItems, remoteError, remoteLoading, loadRemote,
    remoteSize, remotePage, remotePageCount, remoteRows, remoteTotal, remoteSortDir,
    remoteToggleSort, remoteChangeSize, remoteGotoPage, remoteIsSorted,
    restoreConfirm, restoreKeyWarn, panelRestoreHint, PANEL_RESTORE_CMDS,
    askRestore, copyPanelRestore, restoreFrom, showArtifacts,
    closeArtifacts, closeRemote, cancelRestore, closePanelHint,
  }
}
