/**
 * 概览卡片布局（顺序 / 显隐 / 键盘换位）。
 *
 * 从 DashboardView 抽离后单独钉住：这里的规则错了页面不报错——只是顺序不对、
 * 或把用户关掉的卡片又画出来。用假 API 走真实读写路径，不 mock 掉 save/load。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import type { MetricItem } from '@/components/MetricHeader.vue'

vi.mock('@/api/client', () => ({ api: { get: vi.fn(), put: vi.fn() } }))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn(), toastError: vi.fn() }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { useDashboardLayout } = await import('./useDashboardLayout')
const { API } = await import('@/api/endpoints')

const CARDS: MetricItem[] = [
  { id: 'cpu', label: 'CPU', value: '1' },
  { id: 'mem', label: '内存', value: '2' },
  { id: 'disk', label: '磁盘', value: '3' },
  { id: 'load', label: '负载', value: '4' },
  { id: 'net', label: '网络', value: '5' },
]

const ids = (list: MetricItem[]) => list.map(c => c.id)

function make(canLayout = true) {
  return useDashboardLayout({
    canLayout: ref(canLayout),
    cards: () => CARDS,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.get).mockResolvedValue({ cards: [] })
  vi.mocked(api.put).mockImplementation(async (_url: string, body: unknown) => body as never)
})

describe('shownCards：按布局顺序 + 显隐渲染', () => {
  it('尚无布局时按默认顺序全部可见', () => {
    const m = make()
    expect(ids(m.shownCards.value)).toEqual(['cpu', 'mem', 'disk', 'load', 'net'])
  })

  it('按保存的顺序输出，隐藏项不渲染', async () => {
    vi.mocked(api.get).mockResolvedValue({
      cards: [
        { id: 'net', visible: true },
        { id: 'cpu', visible: false },
        { id: 'mem', visible: true },
      ],
    })
    const m = make()
    await m.loadLayout()
    // 未出现在布局里的 disk/load（历史布局早于新增卡片）追加在末尾
    expect(ids(m.shownCards.value)).toEqual(['net', 'mem', 'disk', 'load'])
  })
})

describe('toggleCard：至少保留一张可见卡片', () => {
  it('勾选/取消切换并写回服务端', () => {
    const m = make()
    m.toggleCard('mem')
    expect(m.ensureLayout().find(c => c.id === 'mem')?.visible).toBe(false)
    expect(api.put).toHaveBeenCalledWith(API.settings.dashboard(), expect.objectContaining({
      cards: expect.arrayContaining([{ id: 'mem', visible: false }]),
    }))
  })

  it('取消最后一张可见卡片时拒绝并提示，不写服务端', () => {
    const m = make()
    // 先只留住 cpu
    for (const id of ['mem', 'disk', 'load', 'net']) m.toggleCard(id)
    vi.mocked(api.put).mockClear()
    m.toggleCard('cpu')
    expect(m.ensureLayout().find(c => c.id === 'cpu')?.visible).toBe(true)
    expect(api.put).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('至少保留一张可见卡片', 'warn')
  })
})

describe('排序：拖拽与键盘共用同一出口', () => {
  it('键盘 Alt+→ 与右侧卡片换位并保存', () => {
    const m = make()
    m.onCardKeydown('cpu', { altKey: true, key: 'ArrowRight', preventDefault: vi.fn() } as unknown as KeyboardEvent)
    expect(ids(m.shownCards.value)).toEqual(['mem', 'cpu', 'disk', 'load', 'net'])
    expect(api.put).toHaveBeenCalledTimes(1)
  })

  it('无 Alt 或越界时不改变顺序', () => {
    const m = make()
    const prevent = vi.fn()
    m.onCardKeydown('cpu', { altKey: false, key: 'ArrowRight', preventDefault: prevent } as unknown as KeyboardEvent)
    m.onCardKeydown('cpu', { altKey: true, key: 'ArrowLeft', preventDefault: prevent } as unknown as KeyboardEvent)
    expect(ids(m.shownCards.value)).toEqual(['cpu', 'mem', 'disk', 'load', 'net'])
    expect(api.put).not.toHaveBeenCalled()
    expect(prevent).not.toHaveBeenCalled()
  })

  it('拖拽落下按目标位置插入', () => {
    const m = make()
    m.onDragStart('net', {} as DragEvent)
    m.onDropOn('cpu')
    expect(ids(m.shownCards.value)).toEqual(['net', 'cpu', 'mem', 'disk', 'load'])
  })

  it('无布局权限时拖拽与键盘都不生效', () => {
    const m = make(false)
    m.onDragStart('net', {} as DragEvent)
    m.onDropOn('cpu')
    m.onCardKeydown('cpu', { altKey: true, key: 'ArrowRight', preventDefault: vi.fn() } as unknown as KeyboardEvent)
    expect(ids(m.shownCards.value)).toEqual(['cpu', 'mem', 'disk', 'load', 'net'])
    expect(api.put).not.toHaveBeenCalled()
  })
})
