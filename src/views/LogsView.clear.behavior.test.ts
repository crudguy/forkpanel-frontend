// @vitest-environment jsdom
/**
 * 日志中心清理的可观察行为：文件源原地清空 vs journald 整体裁剪。
 * 两条红线：① 按 source kind 给不同动作，绝不把 journald 当文件删；
 * ② 均需 system.manage 权限 + ConfirmDialog 二次确认。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { defineComponent, h, type Component } from 'vue'
import ToastHost from '@/components/ToastHost.vue'
import LogsView from './LogsView.vue'
import { API } from '@/api/endpoints'
import { mountView } from '@/test/mount'
import { clearToasts, toastTexts, buttonByText } from '@/test/toastHarness'

/** 与 withToastHost 同款，但透传 props（LogsView 的 scope 必须由调用方指定）。 */
function withScopedToastHost(view: Component) {
  return defineComponent({
    name: 'LogsViewWithToastHost',
    inheritAttrs: false,
    setup(_, { attrs }) {
      return () => h('div', [h(view, attrs), h(ToastHost)])
    },
  })
}

const PERMS = ['log.view', 'system.manage']
const SRC = {
  sources: [
    { id: 'system', label: 'System', kind: 'system' },
    { id: 'site:demo/access', label: '站点 demo · 访问日志', kind: 'site_access' },
  ],
}

function dialog(title: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('.mask')]
    .find((mask) => mask.querySelector('.modal-title')?.textContent?.trim() === title) ?? null
}
function confirm(mask: HTMLElement) {
  mask.querySelector<HTMLButtonElement>('.modal-actions .btn-danger')?.click()
}

beforeEach(clearToasts)

describe('日志中心 · 清空与裁剪', () => {
  it('站点文件源：只给「清空当前日志」，确认后 POST clear 并重载', async () => {
    let lists = 0
    const m = await mountView({
      component: withScopedToastHost(LogsView),
      props: { scope: 'sites' },
      perms: PERMS,
      routes: {
        [API.logs.sources()]: SRC,
        [API.logs.read('site:demo/access')]: () => {
          lists += 1
          return { lines: lists === 1 ? [{ ts: null, level: null, text: 'access line' }] : [], capped: false }
        },
        [API.logs.clear('site:demo/access')]: { id: 'site:demo/access', cleared: true },
      },
    })
    expect(buttonByText(m.host, '清空日志')).toBeTruthy()
    expect(m.host.querySelector('button[aria-label="裁剪系统日志"]'), '文件源不得走 journald 裁剪').toBeNull()
    buttonByText(m.host, '清空日志').click()
    await m.flush()
    const mask = dialog('清空当前日志')
    expect(mask, '危险动作必须二次确认').not.toBeNull()
    expect(mask!.textContent).toContain('原地截断')
    confirm(mask!)
    await m.flush()

    expect(m.fake.count(API.logs.clear('site:demo/access'), 'POST')).toBe(1)
    expect(toastTexts().some((t) => t.includes('已清空当前日志文件'))).toBe(true)
    expect(m.fake.calls.filter(c => c.url.startsWith(API.logs.read('site:demo/access'))).length,
      '清空后必须重载日志').toBeGreaterThan(1)
    m.fake.assertClean(); m.cleanup()
  })

  it('journald 源：给「裁剪系统日志」，确认后按保留天数 POST vacuum', async () => {
    const m = await mountView({
      component: withScopedToastHost(LogsView),
      props: { scope: 'system' },
      perms: PERMS,
      routes: {
        [API.logs.sources()]: SRC,
        [API.logs.read('system')]: { lines: [{ ts: 1, level: 'info', text: 'sys line' }], capped: false },
        [API.logs.vacuum()]: { keep_days: 7, vacuumed: true },
      },
    })
    expect(buttonByText(m.host, '裁剪日志')).toBeTruthy()
    expect(m.host.querySelector('button[aria-label="清空当前日志"]'), 'journald 不得当文件清空').toBeNull()
    buttonByText(m.host, '裁剪日志').click()
    await m.flush()
    const mask = dialog('裁剪系统日志')
    expect(mask, '高危全局裁剪必须二次确认').not.toBeNull()
    expect(mask!.textContent).toContain('全部 journald 日志')
    confirm(mask!)
    await m.flush()

    expect(m.fake.count(API.logs.vacuum(), 'POST')).toBe(1)
    expect(m.fake.lastBody(API.logs.vacuum(), 'POST')).toEqual({ keep_days: 7 })
    expect(toastTexts().some((t) => t.includes('保留最近 7 天'))).toBe(true)
    m.fake.assertClean(); m.cleanup()
  })

  it('无 system.manage 权限：不渲染任何清理按钮', async () => {
    const m = await mountView({
      component: LogsView,
      props: { scope: 'sites' },
      perms: ['log.view'],
      routes: {
        [API.logs.sources()]: SRC,
        [API.logs.read('site:demo/access')]: { lines: [], capped: false },
      },
    })
    expect(m.host.querySelector('button[aria-label="清空当前日志"]')).toBeNull()
    expect(m.host.querySelector('button[aria-label="裁剪系统日志"]')).toBeNull()
    m.fake.assertClean(); m.cleanup()
  })
})
