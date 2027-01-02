// @vitest-environment jsdom
/**
 * 弹窗打开时的自动聚焦必须落在**可编辑字段**上，而不是右上角的 X。
 *
 * 背景（2026-11-09 真机实测）：`useModal` 原本聚焦 `focusables()[0]`，而模板里
 * 第一个可聚焦元素几乎总是 `<button class="modal-close" aria-label="关闭">`。
 * 于是文件页的「新建文件夹 / 重命名 / 改权限」弹窗打开后，用户得先按两次 Tab
 * 才能开始打字；需要输入确认词的删除框同理。
 *
 * 修在 `useModal`（一处接入，全项目 30+ 个浮层受益），本文件用 ConfirmDialog
 * 钉住两条行为：有输入字段 ⇒ 聚焦它；没有输入字段 ⇒ 聚焦仍在浮层内（不抛错）。
 *
 * ⚠ 判据是 `document.activeElement` 的实际身份，不是「有没有调用 focus()」——
 *   后者可以被一个聚焦到错误元素的实现满足。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mountView, type Mounted } from '@/test/mount'
import { fakeRaw } from '@/test/apiFake'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import PkgHelpDialog from '@/components/PkgHelpDialog.vue'
import InstallPackageDialog from '@/components/InstallPackageDialog.vue'

// PkgHelpDialog 里的 PkgIcon 会拉 /pkg-logos.json（外置静态数据，见 pkgLogos.ts）：
// 在假件里登记一份空表，否则 assertClean 会记一条未登记请求。
const PKG_LOGOS_ROUTE = { '/pkg-logos.json': fakeRaw('{}', { contentType: 'application/json' }) }

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

describe('弹窗自动聚焦', () => {
  it('需要确认词的确认框：焦点落在输入框，而不是右上角的关闭按钮', async () => {
    m = await mountView({
      component: ConfirmDialog,
      props: { open: true, title: '删除目录', detail: '不可逆', confirmWord: 'demo' },
    })
    await m.flush()

    const input = document.querySelector<HTMLInputElement>('.modal input')
    expect(input, '确认词输入框没渲染出来（挂载前提不成立）').toBeTruthy()
    // 先证明「关闭按钮确实存在且排在 input 之前」——否则这条断言可能因为
    // 模板结构变化（X 被移到后面）而变成恒真的巧合。
    const closeBtn = document.querySelector<HTMLButtonElement>('.modal button[aria-label="关闭"]')
    expect(closeBtn, '关闭按钮没渲染（模板结构已变，本用例前提需复核）').toBeTruthy()
    expect(document.activeElement).toBe(input)
    expect(document.activeElement).not.toBe(closeBtn)
  })

  it('没有输入字段的确认框：焦点仍落在浮层内', async () => {
    m = await mountView({
      component: ConfirmDialog,
      props: { open: true, title: '删除文件' },
    })
    await m.flush()

    expect(document.querySelector('.modal input'), '本用例前提是「无输入字段」').toBeNull()
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog, '弹窗没渲染出来').toBeTruthy()
    expect(dialog!.contains(document.activeElement)).toBe(true)
  })
})

/**
 * 第二轮：焦点落点不能是「说明气泡」按钮。
 *
 * 真机现象（2026-12-10）：软件卡片点「说明」打开说明弹窗后，标题旁的那个 `?`
 * 会自动把一整段说明展开；「切换版本」弹窗同样——版本列表还在异步查询时
 * `<select>` 是 disabled 的，focusables() 过滤后只剩标题旁的 HintTip 与关闭按钮，
 * 于是 list[0] 落到了 HintTip 上。HintTip 的 `@focus` 就是「展开气泡」，
 * 对鼠标用户来说等于弹窗一打开就冒出说明。
 *
 * 判据用气泡节点的**实际存在性**，不是「有没有调用 focus」：焦点落在气泡按钮上
 * 才会渲染 `.hint-tip-bubble`（Teleport 到 body），这才是用户看得见的结果。
 */
const INFO = {
  name: 'nginx', label: 'Nginx', summary: '用途', features: '功能',
  scenes: '场景', entry: '入口', howto: '怎么配',
}

describe('弹窗自动聚焦 · 说明按钮不得抢焦点', () => {
  it('打开软件说明弹窗：焦点不在标题旁的 ? 上，气泡不展开', async () => {
    m = await mountView({
      component: PkgHelpDialog,
      props: { open: true, info: INFO },
      routes: PKG_LOGOS_ROUTE,
    })
    await m.flush()

    const hint = document.querySelector<HTMLButtonElement>('.dlg .hint-tip')
    expect(hint, '弹窗标题旁的 ? 没渲染（用例前提不成立）').toBeTruthy()
    expect(document.activeElement).not.toBe(hint)
    expect(document.querySelector('.hint-tip-bubble'), '说明气泡被自动展开了').toBeNull()
  })

  it('说明气泡没有被改坏：鼠标移入 ? 时仍然展开', async () => {
    m = await mountView({
      component: PkgHelpDialog,
      props: { open: true, info: INFO },
      routes: PKG_LOGOS_ROUTE,
    })
    await m.flush()

    const hint = document.querySelector<HTMLButtonElement>('.dlg .hint-tip')!
    hint.dispatchEvent(new MouseEvent('mouseenter'))
    await m.flush()
    expect(document.querySelector('.hint-tip-bubble'), '悬停再也打不开气泡').toBeTruthy()
  })

  it('切换版本弹窗（版本还在查询、下拉 disabled）同样不展开标题旁的 ?', async () => {
    m = await mountView({
      component: InstallPackageDialog,
      props: {
        open: true, name: 'nginx', label: 'Nginx', versions: [], installed: '1.24.0-1', loading: true,
      },
    })
    await m.flush()

    const hint = document.querySelector<HTMLButtonElement>('.modal .hint-tip')
    expect(hint, '标题旁的 ? 没渲染（用例前提不成立）').toBeTruthy()
    expect(document.activeElement).not.toBe(hint)
    expect(document.querySelector('.hint-tip-bubble'), '说明气泡被自动展开了').toBeNull()
  })
})
