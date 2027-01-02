// @vitest-environment jsdom
/**
 * `PackageTaskDialog`——真挂载行为测试。
 *
 * 钉住两件只有挂载后才成立的事：
 *  1. 多任务逐条展示：状态徽标、百分比与进度条宽度都取自任务行本身，行内无多余按钮；
 *  2. 右上角 X / Esc 都走统一关闭出口（弹窗整体收起，后端任务继续执行）。
 *
 * 进度数据来自 SSE（usePackageTaskStream），本组件只负责展示与关闭语义；
 * 「任务条不再内联在软件页顶部」由 usePackageTaskStream.test.ts 的接线守卫覆盖。
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import PackageTaskDialog from '@/components/PackageTaskDialog.vue'
import type { TaskWatch } from '@/composables/usePackageTaskStream'
import { mountView, type Mounted } from '@/test/mount'

let m: Mounted | null = null
afterEach(() => {
  m?.cleanup(); m = null
  vi.unstubAllGlobals()
})

function tasks(): TaskWatch[] {
  return [
    { id: 1, pkg: 'nginx', label: '安装 nginx', state: 'running', percent: 42, out: ['Get:1 nginx'] },
    { id: 2, pkg: 'redis', label: '安装 redis', state: 'queued', percent: 0, out: [] },
  ]
}
function rows(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('.ts-row'))
}
/** 关闭走 140ms 离场动画；测试里模拟「减少动态效果」让它同步回调。 */
function reduceMotion() {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
}

describe('PackageTaskDialog', () => {
  it('多任务逐条展示状态、百分比与进度条宽度', async () => {
    m = await mountView({ component: PackageTaskDialog, props: { open: true, tasks: tasks() } })
    expect(rows()).toHaveLength(2)
    const first = rows()[0]
    expect(first.textContent).toContain('安装 nginx')
    expect(first.textContent).toContain('42%')
    expect(first.querySelector<HTMLElement>('.progress > i')?.style.width).toBe('42%')
    expect(first.textContent).toContain('Get:1 nginx')
    expect(rows()[1].textContent).toContain('安装 redis')
    // 关闭只保留弹窗级入口（X / 底部按钮 / Esc），行内不再放「关闭」按钮
    expect(first.querySelector('button')).toBeNull()
    expect(rows()[1].querySelector('button')).toBeNull()
  })

  it('右上角 X 关闭弹窗（收起全部任务行，emit close）', async () => {
    reduceMotion()
    const onClose = vi.fn()
    m = await mountView({
      component: PackageTaskDialog,
      props: { open: true, tasks: tasks(), onClose },
    })
    document.body.querySelector<HTMLButtonElement>('.modal-close')!.click()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Esc 走同一个关闭出口', async () => {
    reduceMotion()
    const onClose = vi.fn()
    m = await mountView({
      component: PackageTaskDialog,
      props: { open: true, tasks: tasks(), onClose },
    })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
