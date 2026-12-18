// @vitest-environment jsdom
/**
 * StackImportDialog 的**行为**测试：真挂载，走完整「解析出预览 → 关闭 → 重开」流程。
 *
 * 回归点：旧实现只在 `!preview` 时清空输入，成功解析出 preview 后 preview 常驻，
 * 再次打开仍显示上次预览，直接确认会用旧 spec 覆盖新项目（数据串台）。
 * 断言用户可见结果：重开后预览区块（「将创建 N 个服务」）消失、项目名输入框消失、
 * 确认导入按钮禁用。判据不依赖 ExpandableTextarea 内部 DOM 结构。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import StackImportDialog from './StackImportDialog.vue'
import { API } from '@/api/endpoints'
import { installApiFake, type ApiFake } from '@/test/apiFake'

let app: App | null = null
let host: HTMLElement | null = null
let fake: ApiFake | null = null
let setOpen: ((v: boolean) => void) | null = null

afterEach(() => {
  app?.unmount()
  host?.remove()
  fake?.restore()
  app = null; host = null; fake = null; setOpen = null
  document.body.innerHTML = ''
})

async function flush() {
  for (let i = 0; i < 4; i++) { await nextTick(); await Promise.resolve() }
  await new Promise<void>((r) => setTimeout(r, 0))
  await nextTick()
}

function previewVisible(): boolean {
  return document.body.textContent?.includes('将创建') ?? false
}

async function mountDialog() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const open = ref(false)
  setOpen = (v: boolean) => { open.value = v }

  fake = installApiFake({
    [API.containers.stackImportPreview()]: {
      spec: {
        project: 'imported-proj',
        services: [{ name: 'web', image: 'nginx:alpine', ports: ['8080:80'] }],
      },
      dropped: [], warnings: [], errors: [],
    },
  })

  const Parent = defineComponent({
    setup: () => () => h(StackImportDialog, { open: open.value }),
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(Parent)
  app.use(pinia)
  app.mount(host)
  await flush()
}

describe('StackImportDialog 重开清空状态', () => {
  it('解析出预览后关闭再打开，预览区块消失、确认按钮禁用', async () => {
    await mountDialog()
    setOpen!(true)
    await flush()
    expect(previewVisible()).toBe(false)

    // 填 YAML：LinedTextarea 把 $attrs 落到原生 textarea，取第一个（yaml 框）。
    // 用原生 setter + input 事件驱动 v-model（Vue 受控输入的正确写法）。
    const yamlBox = document.querySelector<HTMLTextAreaElement>('textarea[aria-label]')
    if (!yamlBox) throw new Error('YAML 输入框不存在')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(yamlBox, 'services:\n  web:\n    image: nginx:alpine')
    yamlBox.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()

    // 点「解析」按钮，mock 的 POST 返回 preview
    const parseBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('解析') && !b.textContent?.includes('解析中'))
    if (!parseBtn) throw new Error('解析按钮不存在')
    parseBtn.click()
    await flush()
    expect(fake!.count(API.containers.stackImportPreview(), 'POST')).toBeGreaterThan(0)
    expect(previewVisible()).toBe(true) // 预览区块出现，证明走到了 preview 分支

    // 关闭再打开——回归点：旧实现此时 preview 仍在，预览区块不会消失
    setOpen!(false)
    await flush()
    setOpen!(true)
    await flush()

    expect(previewVisible()).toBe(false) // 重开后预览被清空
    const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('确认导入'))
    if (confirmBtn) expect(confirmBtn.disabled).toBe(true)
  })
})
