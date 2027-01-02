// @vitest-environment jsdom
/**
 * 面板编排（stack）启动按钮的行为测试（真挂载）。
 *
 * 回归点：面板新建的编排保存后不会出现在 `docker compose ls` 里，之前编排表格
 * 只有「编辑」，用户无法从面板把它跑起来（没 up 过 → 项目列表看不到 → 没启动入口
 * 的死锁）。修复后编排行有「启动」按钮，直接用 stack.dir 作 working_dir 调 up。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { mountView, type Mounted } from '@/test/mount'
import ComposeTab from '@/components/containers/ComposeTab.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

const STACK_DIR = '/var/lib/panel/compose-stacks/mystack'

async function mountWithStack() {
  m = await mountView({
    component: ComposeTab,
    props: { active: true, canManage: true, supported: true },
    routes: {
      // 关键：项目列表为空——新建编排还没 up 过，不在 compose ls 里
      [API.containers.composeProjects()]: [],
      [API.containers.list()]: [],
      [API.containers.stacks()]: [
        { project: 'mystack', dir: STACK_DIR, config_file: `${STACK_DIR}/compose.yaml`,
          services: [{ name: 'web', image: 'nginx:alpine' }], externally_modified: false },
      ],
      [API.containers.composeAct('mystack')]: {},
    },
  })
  return m
}

describe('面板编排可从 UI 启动', () => {
  it('编排行有启动按钮，点击带 up + stack.dir 作 working_dir', async () => {
    const mm = await mountWithStack()
    const acts = document.querySelectorAll<HTMLButtonElement>('td.stack-acts button')
    expect([...acts].map((b) => b.textContent?.trim())).toEqual(['启动', '编辑'])
    const start = acts[0]
    expect(start.disabled).toBe(false)
    start.click()
    await mm.flush()

    expect(mm.fake.count(API.containers.composeAct('mystack'), 'POST')).toBe(1)
    expect(mm.fake.lastBody(API.containers.composeAct('mystack'), 'POST')).toEqual({
      action: 'up', working_dir: STACK_DIR,
    })
  })

  it('无 container.manage 权限时启动按钮禁用', async () => {
    m = await mountView({
      component: ComposeTab,
      props: { active: true, canManage: false, supported: true },
      routes: {
        [API.containers.composeProjects()]: [],
        [API.containers.list()]: [],
        [API.containers.stacks()]: [
          { project: 'mystack', dir: STACK_DIR, config_file: `${STACK_DIR}/compose.yaml`,
            services: [], externally_modified: false },
        ],
      },
    })
    const start = document.querySelector<HTMLButtonElement>('td.stack-acts button')
    if (!start) throw new Error('启动按钮不存在')
    expect(start.disabled).toBe(true)
  })
})
