// @vitest-environment jsdom
/**
 * 灾备清单的交互状态（折叠 / 命令展开 / 复制）。
 *
 * 纯数据（三步内容、密钥提示）在 disasterReadiness.test.ts；这里钉交互：
 *  - 默认展开：安全提示首次进页面必须看见，只有用户主动收起才持久化；
 *  - 复制失败必须说出来：静默失败会让人以为密钥副本已经存好了。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'

vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))

const { toast } = await import('@/composables/useToast')
const { DR_STEPS, DR_EXPANDED_KEY } = await import('./disasterReadiness')
const { useDisasterReadiness } = await import('./useDisasterReadiness')

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

describe('整卡折叠态', () => {
  it('没有记忆时默认展开（安全提示不能被藏起来）', () => {
    const m = useDisasterReadiness()
    expect(m.drExpanded.value).toBe(true)
  })

  it('记住用户主动收起：写 0，刷新后仍收起', () => {
    const a = useDisasterReadiness()
    a.toggleDr()

    expect(a.drExpanded.value).toBe(false)
    expect(localStorage.getItem(DR_EXPANDED_KEY)).toBe('0')

    const b = useDisasterReadiness()
    expect(b.drExpanded.value).toBe(false)
  })

  it('再展开写 1', () => {
    localStorage.setItem(DR_EXPANDED_KEY, '0')
    const m = useDisasterReadiness()
    expect(m.drExpanded.value).toBe(false)

    m.toggleDr()

    expect(m.drExpanded.value).toBe(true)
    expect(localStorage.getItem(DR_EXPANDED_KEY)).toBe('1')
  })
})

describe('每一步的命令折叠', () => {
  it('默认全收起', () => {
    const m = useDisasterReadiness()
    expect(m.cmdOpen.value).toEqual({})
  })

  it('各步独立切换，互不影响', () => {
    const m = useDisasterReadiness()
    m.toggleCmds('master-key')
    expect(m.cmdOpen.value['master-key']).toBe(true)
    expect(m.cmdOpen.value['ca-key']).toBeUndefined()

    m.toggleCmds('ca-key')
    expect(m.cmdOpen.value['master-key']).toBe(true)
    expect(m.cmdOpen.value['ca-key']).toBe(true)

    m.toggleCmds('master-key')
    expect(m.cmdOpen.value['master-key']).toBe(false)
    expect(m.cmdOpen.value['ca-key']).toBe(true)
  })
})

describe('复制命令', () => {
  it('复制该步全部命令（一条一行），并提示已复制', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const m = useDisasterReadiness()
    const step = DR_STEPS.find((s) => s.id === 'master-key')!

    await m.copyStep('master-key')

    expect(writeText).toHaveBeenCalledWith(step.commands.join('\n'))
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('命令已复制'))
  })

  it('未知步骤：不碰剪贴板也不提示', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const m = useDisasterReadiness()

    await m.copyStep('nope')

    expect(writeText).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })

  it('浏览器拒绝复制：让用户手动选中，不假装成功', async () => {
    const writeText = vi.fn(async () => { throw new Error('denied') })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const m = useDisasterReadiness()

    await m.copyStep('ca-key')

    expect(toast).toHaveBeenCalledWith(expect.stringContaining('手动'), 'warn')
  })
})

describe('源码接线守卫', () => {
  it('BackupsView 必须消费 useDisasterReadiness，且不得再抄回本地折叠 / 复制', () => {
    const src = readFileSync('src/views/BackupsView.vue', 'utf8')
    expect(src).toContain("from '@/composables/useDisasterReadiness'")
    expect(src).toContain('useDisasterReadiness()')
    for (const name of ['drExpanded', 'cmdOpen', 'toggleDr', 'toggleCmds', 'copyStep']) {
      expect(src).toMatch(new RegExp(`\\b${name}\\b`))
    }
    expect(src).not.toContain('function toggleDr(')
    expect(src).not.toContain('async function copyStep(')
    expect(src).not.toContain('loadDrExpanded()')
  })
})
