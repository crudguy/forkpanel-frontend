// @vitest-environment jsdom
//
/**
 * `ChangePasswordDialog`——真挂载行为测试。
 *
 * 钉住两件在源码里看不出来、只有浏览器会替我们做的事：
 *  1. 弹窗打开时「当前密码」必须是空的（不预填、不复用上一次输入）；
 *  2. 该字段给浏览器的指令不能是 `current-password`——否则浏览器密码管理器会
 *     把本 origin 已保存的登录口令直接填进来，用户没敲一个字，「当前密码」
 *     这一关就被绕过（口令改过之后填进去的还是过期值，只表现为一个莫名的
 *     「当前密码不正确」）。
 *
 * ⚠ 能自动化的只有第 2 条这一层「指令」：jsdom 不跑浏览器密码管理器，真正
 *   的填充行为没法在这里复现。所以这里断言的是 DOM 上的 autocomplete 取值，
 *   而不是去读 .vue 源码里的字符串（源码镜像测试挡不住任何真实回归）。
 */
import { describe, it, expect, afterEach } from 'vitest'
import ChangePasswordDialog from '@/components/ChangePasswordDialog.vue'
import { mountView, type Mounted } from '@/test/mount'

let m: Mounted | null = null
afterEach(() => { m?.cleanup(); m = null })

/** 弹窗 Teleport 到 body，故从 document.body 取，不从挂载点取。 */
function passwordInputs(): HTMLInputElement[] {
  return Array.from(document.body.querySelectorAll<HTMLInputElement>('input[type="password"]'))
}

async function mount(open = true) {
  m = await mountView({ component: ChangePasswordDialog, props: { open } })
  await m.flush()
}

describe('ChangePasswordDialog', () => {
  it('打开时三个密码框都在，且当前密码为空', async () => {
    await mount(true)
    const [old, nw, confirm2] = passwordInputs()
    expect(passwordInputs()).toHaveLength(3)
    expect(old.value).toBe('')
    expect(nw.value).toBe('')
    expect(confirm2.value).toBe('')
  })

  it('当前密码不接受浏览器自动填充（autocomplete 不是 current-password）', async () => {
    await mount(true)
    const [old, nw, confirm2] = passwordInputs()
    // 负向对照：改回 current-password（或漏写该属性 → 浏览器按启发式判定）
    // 都必须让本用例变红。new-password 是唯一能让 Chrome/Edge 不填充已存凭据的取值。
    expect(old.getAttribute('autocomplete')).toBe('new-password')
    expect(nw.getAttribute('autocomplete')).toBe('new-password')
    expect(confirm2.getAttribute('autocomplete')).toBe('new-password')
  })

  it('未打开时不渲染任何密码框', async () => {
    await mount(false)
    expect(passwordInputs()).toHaveLength(0)
  })
})
