// @vitest-environment jsdom
// 主机监控曲线 → 日志页的绝对时间下钻：?at=<unix> 必须真的变成 since/until 查询。
//
// 判据是 fetch 层记录的实际 URL 参数，不是源码里有没有出现 'at' 字样。
import { describe, it, expect } from 'vitest'
import LogsView from './LogsView.vue'
import { API } from '@/api/endpoints'
import { mountView, capsAllOk } from '@/test/mount'

const PERMS = ['log.view', 'system.view']
const AT = Math.floor(Date.now() / 1000) - 3600 // 一小时内，落在 90 天有效窗口内

function sources() {
  return { sources: [{ id: 'system', label: 'System', kind: 'system' }] }
}

function readCallUrl(m: { fake: { calls: { url: string }[] } }): string | undefined {
  return m.fake.calls.find(c => c.url.startsWith(API.logs.read('system') + '?'))?.url
}

function queryOf(url: string) {
  return new URL(url, 'http://localhost').searchParams
}

describe('日志页 · 监控曲线时间下钻', () => {
  it('?at= 精确转成前后 5 分钟的 since/until，并提示来源', async () => {
    const m = await mountView({
      component: LogsView,
      perms: PERMS,
      caps: capsAllOk(),
      query: { at: String(AT) },
      routes: {
        [API.logs.sources()]: sources(),
        [API.logs.read('system')]: { lines: [{ ts: AT, level: 'info', text: 'spike' }], capped: false },
      },
    })

    const url = readCallUrl(m)
    expect(url, '没有按 at 发起日志读取').toBeTruthy()
    const q = queryOf(url!)
    expect(q.get('since')).toBe(String(AT - 300))
    expect(q.get('until')).toBe(String(AT + 300))
    expect(m.host.textContent).toContain('前后 5 分钟')
    expect(m.host.textContent).toContain('来自主机监控曲线')

    // 历史时间点与实时跟随 / 下载 / 统计口径不一致，必须禁用而不是假装可用
    const btn = (label: string) => Array.from(m.host.querySelectorAll('button'))
      .find(b => b.textContent?.includes(label))
    expect(btn('实时跟随')?.disabled).toBe(true)
    expect(btn('下载')?.disabled).toBe(true)
    expect(btn('统计')?.disabled).toBe(true)

    m.fake.assertClean(); m.cleanup()
  })

  it('未来或垃圾 at 被忽略：退回普通读取，不产生 until', async () => {
    const m = await mountView({
      component: LogsView,
      perms: PERMS,
      caps: capsAllOk(),
      query: { at: 'not-a-number' },
      routes: {
        [API.logs.sources()]: sources(),
        [API.logs.read('system')]: { lines: [], capped: false },
      },
    })

    const url = readCallUrl(m)
    expect(url, '非法 at 也应该正常读取日志').toBeTruthy()
    expect(queryOf(url!).get('until')).toBeNull()
    expect(m.host.textContent).not.toContain('前后 5 分钟')

    m.fake.assertClean(); m.cleanup()
  })

  it('清除定位后回到普通读取（不再传 until）', async () => {
    const m = await mountView({
      component: LogsView,
      perms: PERMS,
      caps: capsAllOk(),
      query: { at: String(AT) },
      routes: {
        [API.logs.sources()]: sources(),
        [API.logs.read('system')]: { lines: [], capped: false },
      },
    })

    const clear = Array.from(m.host.querySelectorAll('button'))
      .find(b => b.textContent?.trim() === '返回全部时间')
    expect(clear, '找不到「返回全部时间」').toBeTruthy()
    clear!.click()
    await m.flush()

    const urls = m.fake.calls.filter(c => c.url.startsWith(API.logs.read('system') + '?')).map(c => c.url)
    expect(urls.length).toBeGreaterThan(1)
    expect(queryOf(urls[urls.length - 1]).get('until')).toBeNull()
    expect(m.host.textContent).not.toContain('前后 5 分钟')

    m.fake.assertClean(); m.cleanup()
  })
})
