// @vitest-environment jsdom
/**
 * 容器删除入口的真挂载行为测试：
 * ① 七个动作按钮都在、删除按钮可点（此前列宽不够被裁掉）；
 * ② 删除确认框把风险说明与「强制删除」勾选项框进同一个说明块。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { API } from '@/api/endpoints'
import { mountView, type Mounted } from '@/test/mount'
import ContainersTab from '@/components/containers/ContainersTab.vue'

let m: Mounted | null = null
afterEach(() => {
  if (!m) return
  const f = m.fake
  m.cleanup()
  m = null
  f.assertClean()
})

async function mountTab() {
  m = await mountView({
    component: ContainersTab,
    props: { active: true, canManage: true, canViewLogs: true, supported: true, canExec: true },
    routes: {
      [API.containers.list()]: [
        { id: 'abc123def456', name: 'probe-nginx', image: 'nginx:alpine', state: 'running',
          status: 'Up 3 hours', ports: '8080->80/tcp', created: '3 hours ago', remark: '' },
      ],
      [API.containers.remove('abc123def456')]: {},
    },
  })
  return m
}

describe('容器删除按钮与确认弹窗', () => {
  it('七个动作按钮齐全，删除按钮在 DOM 中可点', async () => {
    const mm = await mountTab()
    const acts = document.querySelectorAll<HTMLButtonElement>('td.acts button')
    expect([...acts].map((b) => b.getAttribute('aria-label')))
      .toEqual(['启动', '停止', '重启', '编辑', '日志', '终端', '删除'])
    const del = [...acts].find((b) => b.getAttribute('aria-label') === '删除')
    if (!del) throw new Error('删除按钮不存在')
    expect(del.disabled).toBe(false)
    expect(mm.fake.count(API.containers.list(), 'GET')).toBeGreaterThan(0)
  })

  it('说明段与强制删除勾选项共用同一个边框块', async () => {
    await mountTab()
    const del = [...document.querySelectorAll<HTMLButtonElement>('td.acts button')]
      .find((b) => b.getAttribute('aria-label') === '删除')
    if (!del) throw new Error('删除按钮不存在')
    del.click()
    await m!.flush()

    const box = document.querySelector('.modal .modal-detail-group.boxed')
    if (!box) throw new Error('说明边框块不存在（判据定位失效会静默空集通过）')
    expect(box.querySelector('.modal-lead')?.textContent).toContain('容器内未持久化')
    expect(box.querySelector('.modal-extra')?.textContent).toContain('强制删除')
    expect(box.querySelector('.modal-extra')?.classList.contains('in-box')).toBe(true)
  })
})
