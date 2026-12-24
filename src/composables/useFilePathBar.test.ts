// @vitest-environment jsdom
/**
 * 文件页路径输入框：绝对 / 相对 / 越界 / 空输入四条分界。
 *
 * 越界不导航只报错是刻意的：否则路径栏会把用户送到 50001 的页面，而面包屑
 * 还停在旧目录——用户不知道自己是怎么进去的。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { useFilePathBar } from './useFilePathBar'

function make(current = '/srv', allowed: string[] = []) {
  const error = ref('')
  const navigate = vi.fn()
  const m = useFilePathBar({
    currentPath: () => current,
    isAllowed: (p) => allowed.length === 0 || allowed.some((r) => p === r || p.startsWith(`${r}/`)),
    error,
    navigate,
  })
  return { m, error, navigate }
}

beforeEach(() => { vi.clearAllMocks() })

describe('useFilePathBar', () => {
  it('beginPathEdit 用当前路径填输入框并聚焦', async () => {
    const { m } = make('/srv/app')
    const el = document.createElement('input')
    document.body.appendChild(el)
    m.pathInput.value = el
    m.beginPathEdit()
    expect(m.pathEditing.value).toBe(true)
    expect(m.pathDraft.value).toBe('/srv/app')
    await nextTick()
    expect(document.activeElement).toBe(el)
    el.remove()
  })

  it('绝对路径：归一化后跳转', () => {
    const { m, navigate } = make('/srv')
    m.pathDraft.value = '  /home/u/  '
    m.commitPathEdit()
    expect(navigate).toHaveBeenCalledWith('/home/u')
    expect(m.pathEditing.value).toBe(false)
  })

  it('相对路径：按当前目录解析', () => {
    const { m, navigate } = make('/srv')
    m.pathDraft.value = 'logs'
    m.commitPathEdit()
    expect(navigate).toHaveBeenCalledWith('/srv/logs')
  })

  it('空输入 = 取消，不跳到根', () => {
    const { m, navigate } = make('/srv')
    m.pathDraft.value = '   '
    m.commitPathEdit()
    expect(navigate).not.toHaveBeenCalled()
    expect(m.pathEditing.value).toBe(false)
  })

  it('与当前目录相同：不重复加载', () => {
    const { m, navigate } = make('/srv')
    m.pathDraft.value = '/srv/'
    m.commitPathEdit()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('越界：不导航，错误条说明原因', () => {
    const { m, navigate, error } = make('/home/u', ['/home/u'])
    m.pathDraft.value = '/etc'
    m.commitPathEdit()
    expect(navigate).not.toHaveBeenCalled()
    expect(error.value).toContain('/etc')
    expect(error.value).toContain('不在授权范围')
  })

  it('cancelPathEdit 只退出编辑态', () => {
    const { m, navigate } = make('/srv')
    m.beginPathEdit()
    m.cancelPathEdit()
    expect(m.pathEditing.value).toBe(false)
    expect(navigate).not.toHaveBeenCalled()
  })
})
