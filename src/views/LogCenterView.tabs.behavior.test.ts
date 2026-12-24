// @vitest-environment jsdom
/**
 * 日志中心 Tab 条：统一入口的各日志类别按权限单独可见。
 *
 * 判据是渲染出的 tab 标签，而不是源码里有没有写某个权限名：Tab 与侧栏共用
 * whyDisabledForPath，缺权限时整条不出现（避免点进去才发现被挡）。
 */
import { describe, it, expect } from 'vitest'
import { mountView } from '@/test/mount'
import LogCenterView from './LogCenterView.vue'

function tabLabels(host: HTMLElement): string[] {
  return [...host.querySelectorAll('[role="tab"]')].map(t => (t.textContent ?? '').trim())
}

describe('日志中心 · 类别 Tab', () => {
  it('有 site.view 与 security.manage 时展示全部类别（含审计）', async () => {
    const m = await mountView({
      component: LogCenterView,
      perms: ['log.view', 'site.view', 'security.manage', 'audit.view'],
    })
    expect(tabLabels(m.host)).toEqual([
      '系统日志', '应用日志', '网站日志', 'WAF 日志', 'SSH 登录', '审计日志',
    ])
    m.fake.assertClean(); m.cleanup()
  })

  it('只有 log.view 时保留系统/应用/网站，不出现 WAF / SSH / 审计', async () => {
    const m = await mountView({ component: LogCenterView, perms: ['log.view'] })
    expect(tabLabels(m.host)).toEqual(['系统日志', '应用日志', '网站日志'])
    m.fake.assertClean(); m.cleanup()
  })
})
