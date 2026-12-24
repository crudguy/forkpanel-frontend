/**
 * 文件上传（从 FilesView 抽离的样板）。
 *
 * 钉住四条页面上看不出来、错了却很难排查的行为：
 *   1. 无写权限时**不发任何请求**（拖拽入口正是靠这个兜底）；
 *   2. 小文件走单请求、大文件走分片，且按阈值分流（分叉会让大文件卡在 8MB 内存里）；
 *   3. 分片会跳过已收到的片（会话内续传），否则重试等于重传；
 *   4. 部分失败要逐条列出，上传成功后若被筛选隐藏要明确提示，不能让人以为没传上去。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), putRaw: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn(), toastError: vi.fn() }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useFileUpload, MULTIPART_THRESHOLD } = await import('./useFileUpload')
const { API } = await import('@/api/endpoints')

type Opts = Parameters<typeof useFileUpload>[0]

function mkFile(name: string, size: number): File {
  return {
    name,
    size,
    slice: vi.fn((start: number, end: number) => ({ name, start, end })),
  } as unknown as File
}

function mkUpload(over: Partial<Opts> = {}) {
  const error = { value: '' } as Opts['error']
  const reload = vi.fn(async () => {})
  const m = useFileUpload({
    canWrite: () => true,
    error,
    currentPath: () => '/www',
    filter: () => '',
    reload,
    confirmOverwrite: () => true,
    ...over,
  })
  return { m, error, reload }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('权限与空输入', () => {
  it('无写权限：直接返回，不发请求也不进上传态', async () => {
    const { m, reload } = mkUpload({ canWrite: () => false })
    await m.uploadFiles([mkFile('a.txt', 10)])
    expect(api.putRaw).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
    expect(m.uploading.value).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('空文件列表：不发请求', async () => {
    const { m } = mkUpload()
    await m.uploadFiles([])
    expect(api.putRaw).not.toHaveBeenCalled()
  })
})

describe('小文件直传', () => {
  it('走 upload 端点并带上目标路径，成功后刷新列表并 toast', async () => {
    const { m, reload } = mkUpload()
    vi.mocked(api.putRaw).mockResolvedValue({ path: '/www/a.txt', size: 10 })
    await m.uploadFiles([mkFile('a.txt', 10)])
    expect(api.putRaw).toHaveBeenCalledWith(
      API.files.upload(), expect.anything(), { params: { path: '/www/a.txt' } })
    expect(api.post).not.toHaveBeenCalled() // 没走分片
    expect(reload).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith('已上传 1 个文件')
    expect(m.uploading.value).toBe(false)
  })
})

describe('大文件分片', () => {
  it('按 init → 查已收分片 → 补齐缺失片 → complete 的次序执行', async () => {
    const big = mkFile('big.iso', MULTIPART_THRESHOLD + 10)
    vi.mocked(api.post)
      .mockResolvedValueOnce({ upload_id: 'u1', chunk_size: 4, total_chunks: 2 })
      .mockResolvedValueOnce({ path: '/www/big.iso', size: big.size })
    vi.mocked(api.get).mockResolvedValue({ received: [0] }) // 第 0 片已传过
    vi.mocked(api.putRaw).mockResolvedValue({})
    const { m } = mkUpload()

    await m.uploadFiles([big])

    expect(api.post).toHaveBeenNthCalledWith(1, API.files.multipartInit(), { path: '/www/big.iso', size: big.size })
    expect(api.get).toHaveBeenCalledWith(API.files.multipartItem('u1'))
    // 只补第 1 片
    expect(api.putRaw).toHaveBeenCalledTimes(1)
    expect(api.putRaw).toHaveBeenCalledWith(API.files.multipartChunk('u1', 1), expect.anything())
    expect(api.post).toHaveBeenNthCalledWith(2, API.files.multipartComplete('u1'))
    expect(toast).toHaveBeenCalledWith('已上传 1 个文件（大文件走了分片通道）')
  })

  it('进度文案随分片推进，结束后清空', async () => {
    const big = mkFile('big.iso', MULTIPART_THRESHOLD + 10)
    let seen = ''
    vi.mocked(api.post)
      .mockResolvedValueOnce({ upload_id: 'u1', chunk_size: 4, total_chunks: 2 })
      .mockResolvedValueOnce({ path: '/www/big.iso', size: big.size })
    vi.mocked(api.get).mockResolvedValue({ received: [] })
    vi.mocked(api.putRaw).mockImplementation(async () => {
      seen = (m.uploadLabel.value)
      return {}
    })
    const { m } = mkUpload()
    await m.uploadFiles([big])
    expect(seen).toContain('/2 片')
    expect(m.uploadLabel.value).toBe('')
  })
})

describe('失败与筛选提示', () => {
  it('部分失败：逐条列出文件名与原因，仍刷新列表', async () => {
    const { m, error, reload } = mkUpload()
    vi.mocked(api.putRaw)
      .mockRejectedValueOnce(new Error('磁盘满'))
      .mockResolvedValueOnce({ path: '/www/ok.txt', size: 1 })
    await m.uploadFiles([mkFile('bad.txt', 10), mkFile('ok.txt', 10)])
    expect(error.value).toContain('bad.txt')
    expect(error.value).toContain('磁盘满')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('成功后若有筛选且新文件不匹配，明确提示"列表中不可见"', async () => {
    const { m } = mkUpload({ filter: () => 'log' })
    vi.mocked(api.putRaw).mockResolvedValue({ path: '/www/a.txt', size: 10 })
    await m.uploadFiles([mkFile('a.txt', 10)])
    expect(toast).toHaveBeenCalledWith(
      '已上传，但 a.txt 不匹配当前筛选「log」，列表中不可见')
  })
})

describe('同名覆盖确认', () => {
  it('命中同名且用户取消：不发请求，也不刷新', async () => {
    const { m, reload } = mkUpload({
      existingNames: () => new Set(['a.txt']),
      confirmOverwrite: () => false,
    })
    await m.uploadFiles([mkFile('a.txt', 10)])
    expect(api.putRaw).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
    expect(m.uploading.value).toBe(false)
  })

  it('未命中不弹确认；命中且确认后照常上传', async () => {
    const confirm = vi.fn(() => true)
    vi.mocked(api.putRaw).mockResolvedValue({ path: '/www/a.txt', size: 10 })
    const { m } = mkUpload({ existingNames: () => new Set(['a.txt']), confirmOverwrite: confirm })
    await m.uploadFiles([mkFile('b.txt', 10)])
    expect(confirm).not.toHaveBeenCalled()
    await m.uploadFiles([mkFile('a.txt', 10)])
    expect(confirm).toHaveBeenCalledWith(['a.txt'])
    expect(api.putRaw).toHaveBeenCalledTimes(2)
  })
})

describe('FilesView 接线', () => {
  const SRC = readFileSync(new URL('../views/FilesView.vue', import.meta.url), 'utf8')

  it('上传实现用 composable，视图内不再自己写分片逻辑', () => {
    expect(SRC).toContain('useFileUpload')
    expect(SRC).toContain('uploadFiles(')
    // 反向：分片实现若回流到视图，说明又出现两份实现（两个入口各接一份就分叉）
    expect(SRC).not.toMatch(/multipartInit|multipartChunk|multipartComplete/)
  })

  it('选择框与拖拽两个入口共用同一个 uploadFiles', () => {
    const calls = SRC.match(/void uploadFiles\(/g) ?? []
    expect(calls).toHaveLength(2)
  })

  it('同名覆盖确认接页面 ConfirmDialog，不再使用浏览器原生 window.confirm', () => {
    const UP_SRC = readFileSync(new URL('./useFileUpload.ts', import.meta.url), 'utf8')
    expect(UP_SRC).not.toContain('window.confirm')
    expect(SRC).toContain('confirmOverwrite')
    expect(SRC).toContain('覆盖同名文件')
  })
})
