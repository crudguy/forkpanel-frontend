/**
 * 系统自动备份（面板库每日快照，`panel-<unix>.db`）的列表与单份删除。
 *
 * 从 BackupsView 抽出的原因：这块此前在页面上**完全不存在**——产物接口只认
 * `plan<id>-` 前缀，于是面板每天 03:30 在写备份、用户一条都看不到，也不知道
 * 它们正在堆积。抽成 composable 后，失败可见 / 实际保留值 / 每日开关三条语义
 * 都能单独测；单份删除同样收敛在这里，成功即刷新列表。
 */
import { ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useTableControls, type SortColumn } from '@/composables/useTableControls'
import type { SystemBackup, SystemBackupsResp } from '@/api/types'

export function useBackupSystem() {
  const sysItems = ref<SystemBackup[]>([])
  // ── 系统自动备份表：分页 + 排序（文件名含时间戳，时间倒序即最新快照在前）──
  const sysSortCols: SortColumn<SystemBackup>[] = [
    { key: 'name', dir: 'asc', compare: (a, b) => (a.name ?? '').localeCompare(b.name ?? '') },
    { key: 'size', dir: 'desc', compare: (a, b) => (a.size ?? 0) - (b.size ?? 0) },
    { key: 'mtime', dir: 'desc', compare: (a, b) => (a.mtime ?? 0) - (b.mtime ?? 0) },
  ]
  const {
    size: sysSize, page: sysPage, pageCount: sysPageCount, pageRows: sysRows,
    total: sysTotal, sortDir: sysSortDir, toggleSort: sysToggleSort,
    changeSize: sysChangeSize, gotoPage: sysGotoPage, isSorted: sysIsSorted,
  } = useTableControls<SystemBackup>({
    rows: sysItems, defaultSize: 100, defaultSort: { key: 'mtime', dir: 'desc' }, columns: sysSortCols,
    persistKey: 'backups.sys',
  })

  const sysError = ref('')
  const sysLoading = ref(false)
  /** 实际保留份数（后端下发的生效值；页面不得写死 7——改过 backup_keep 的机器会说谎） */
  const sysKeep = ref(0)
  /** 每日备份是否启用：用于区分「关了」与「还没到 03:30」，两者处置完全不同 */
  const sysDailyOn = ref(true)

  async function loadSystem() {
    sysLoading.value = true
    try {
      const r = await api.get<SystemBackupsResp>(API.backups.system())
      sysItems.value = r.items ?? []
      sysKeep.value = r.keep ?? 0
      sysDailyOn.value = r.daily_backup !== false
      sysError.value = ''
    } catch (e) {
      // 失败必须说出来：这一卡的全部价值就是"让你知道面板在备份"，静默空白等于骗人
      sysError.value = errorText(e)
    } finally {
      sysLoading.value = false
    }
  }

  /** 下载走同源导航（cookie 自动带上），不需要额外拼 Authorization。 */
  function systemDownloadUrl(name: string) { return API.backups.systemDownload(name) }

  /** 删除单份快照（backup.manage）。失败返回文案供确认框展示，成功即刷新列表。 */
  async function delSystem(name: string): Promise<string> {
    try {
      await api.del(API.backups.systemDelete(name))
      await loadSystem()
      return ''
    } catch (e) {
      return errorText(e)
    }
  }

  return {
    sysItems,
    sysSize, sysPage, sysPageCount, sysRows, sysTotal, sysSortDir,
    sysToggleSort, sysChangeSize, sysGotoPage, sysIsSorted,
    sysError, sysLoading, sysKeep, sysDailyOn,
    loadSystem, systemDownloadUrl, delSystem,
  }
}
