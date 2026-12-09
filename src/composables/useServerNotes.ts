/**
 * 概览页「本机便签」状态与操作。
 *
 * 从 DashboardView 抽离的原因：DashboardView 体量已很大（>1200 行），
 * 便签块是独立职责（加载/新增/保存/删除/时间格式），抽成 composable 后
 * 视图只负责渲染，逻辑也可独立单测。
 */
import { computed, ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { fmtMonthDay, type ServerNote } from '@/api/types'
import { toast } from '@/composables/useToast'

export function useServerNotes(canManageSource: () => boolean) {
  const notes = ref<ServerNote[]>([])
  const noteLoaded = ref(false)
  const adding = ref(false)
  const delNote = ref<ServerNote | null>(null)
  const noteErr = ref('')
  const canManage = computed(canManageSource)

  async function loadNotes() {
    try {
      const r = await api.get<ServerNote[]>(API.server.notes())
      notes.value = r ?? []
      noteErr.value = ''
    } catch (e) {
      noteErr.value = errorText(e)
    }
    noteLoaded.value = true
  }

  /** 保存既有便签：成功后本地更新，不整表 reload（updated_at 取本地秒，展示足够） */
  async function saveNote(id: number, v: string) {
    await api.patch(API.server.note(id), { content: v })
    const n = notes.value.find(x => x.id === id)
    if (n) {
      n.content = v
      n.updated_at = Math.floor(Date.now() / 1000)
    }
  }

  /** 新增便签（写需 system.manage） */
  async function saveNew(v: string) {
    await api.post(API.server.notes(), { content: v })
    await loadNotes()
    adding.value = false
  }

  function doDeleteNote() {
    const n = delNote.value
    if (!n) return
    delNote.value = null
    api.del(API.server.note(n.id)).then(() => {
      notes.value = notes.value.filter(x => x.id !== n.id)
      toast('便签已删除')
    }).catch((e) => { noteErr.value = errorText(e) })
  }

  /** 相对时间（便签时间戳是展示信息；超 30 天退化为 MM-DD） */
  function noteTime(ts: number): string {
    const s = Math.max(0, Math.floor(Date.now() / 1000) - ts)
    if (s < 60) return '刚刚'
    if (s < 3600) return `${Math.floor(s / 60)} 分钟前`
    if (s < 86400) return `${Math.floor(s / 3600)} 小时前`
    if (s < 30 * 86400) return `${Math.floor(s / 86400)} 天前`
    return fmtMonthDay(ts)
  }

  return {
    notes, noteLoaded, adding, delNote, noteErr, canManage,
    loadNotes, saveNote, saveNew, doDeleteNote, noteTime,
  }
}
