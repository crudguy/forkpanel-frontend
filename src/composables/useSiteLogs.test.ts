// @vitest-environment jsdom
/**
 * 站点日志「查看 / 清空」的行为测试。
 *
 * 重点在两条容易静默退化的语义：
 *  - 清空失败必须落在**弹窗内的 formError**，写页面级 error 会被遮罩盖住；
 *  - 清空是两步（先确认、再提交），确认态不能泄漏到下一次操作。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { ref } from 'vue'
import type { Site } from '@/api/types'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { post: vi.fn() } }
})
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useSiteLogs } = await import('./useSiteLogs')
const { API } = await import('@/api/endpoints')

function make(site: Site | null = { id: 7, name: 'demo' } as unknown as Site) {
  const editing = ref<Site | null>(site)
  const busy = ref(false)
  const formError = ref('')
  const errSeq = ref(0)
  const m = useSiteLogs({ editing, busy, formError, errSeq })
  return { m, editing, busy, formError, errSeq }
}

beforeEach(() => { vi.clearAllMocks() })

describe('查看日志', () => {
  it('新标签打开下载端点并带 noopener', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { m } = make()
    m.viewLog('access')
    expect(open).toHaveBeenCalledWith(API.sites.logDownload(7, 'access'), '_blank', 'noopener')
    open.mockRestore()
  })

  it('新建站点（editing=null）时不打开任何链接', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { m } = make(null)
    m.viewLog('error')
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
  })
})

describe('清空日志：先确认再提交', () => {
  it('点「清空」只进入确认态，不发请求；取消后复位', async () => {
    const { m } = make()
    await m.clearLog('access')
    expect(m.clearAsk.value).toBe('access')
    expect(api.post).not.toHaveBeenCalled()

    m.cancelClear()
    expect(m.clearAsk.value).toBeNull()
  })

  it('确认后提交 kind、清空确认态、toast 成功，并释放 busy', async () => {
    vi.mocked(api.post).mockResolvedValue({} as never)
    const { m, busy, formError } = make()

    await m.clearLog('error')
    await m.confirmClear()

    expect(api.post).toHaveBeenCalledWith(API.sites.logClear(7), { kind: 'error' })
    expect(m.clearAsk.value).toBeNull()
    expect(toast).toHaveBeenCalledWith('错误日志已清空')
    expect(busy.value).toBe(false)
    expect(formError.value).toBe('')
  })

  it('无待确认项时 confirmClear 是 no-op', async () => {
    const { m } = make()
    await m.confirmClear()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('★ 失败落弹窗内 formError（不是页面级），且错误序号递增', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('boom'))
    const { m, busy, formError, errSeq } = make()

    await m.clearLog('access')
    await m.confirmClear()

    expect(formError.value).toBe('请求失败，请稍后重试')
    expect(errSeq.value).toBe(1)
    expect(busy.value).toBe(false)
    expect(toast).not.toHaveBeenCalled()
  })

  it('新建站点没有可清空的日志 → 不进入确认态', async () => {
    const { m } = make(null)
    await m.clearLog('access')
    expect(m.clearAsk.value).toBeNull()
  })
})

describe('源码接线守卫：SiteFormDialog 必须走 useSiteLogs', () => {
  // jsdom 环境下 import.meta.url 不一定是 file: 协议，直接用 cwd 相对路径。
  const src = readFileSync('src/components/SiteFormDialog.vue', 'utf8')

  it('导入并调用 composable；确认条的取消走动作而不是直接给解构 ref 赋值', () => {
    expect(src).toContain("from '@/composables/useSiteLogs'")
    expect(src).toContain('useSiteLogs({')
    expect(src).toContain('@click="cancelClear"')
    expect(src).not.toContain('@click="clearAsk = null"')
  })

  it('旧的本地实现没有残留', () => {
    expect(src).not.toContain('async function confirmClear()')
    expect(src).not.toContain('const clearAsk = ref<')
  })
})
