// @vitest-environment jsdom
// 计划任务「执行历史」：必须真发契约请求、真渲染记录，且如实说明自动执行不记录。
//
// ⚠ 这里不测「源码里有没有 API.cron.runs 字样」——那是恒绿写法。
// 判据是点击后的实际请求 + Teleport 到 body 的真实 DOM。
import { describe, it, expect, afterEach } from 'vitest'
import CronView from './CronView.vue'
import { API } from '@/api/endpoints'
import { fakeError } from '@/test/apiFake'
import { mountView, capsAllOk } from '@/test/mount'

const PERMS = ['cron.view', 'cron.manage', 'system.view']

function job() {
  return {
    id: 'backup-db', expr: '0 3 * * *', command: '/usr/local/bin/backup.sh',
    user: 'root', enabled: true, timeout_sec: 1800,
    last_run_at: null, last_status: null, next: [],
  }
}

function runs() {
  return [
    { id: '7', started_at: 1700000300, finished_at: 1700000360, exit_code: 0,
      output_path: '/tmp/panel-task-7.log', state: 'ok' },
    { id: '6', started_at: 1700000200, finished_at: 1700000243, exit_code: 3,
      output_path: '/tmp/panel-task-6.log', state: 'failed' },
  ]
}

async function clickHistory(m: { host: HTMLElement; flush: () => Promise<void> }) {
  const btn = Array.from(m.host.querySelectorAll('button'))
    .find((b) => b.textContent?.trim() === '历史')
  expect(btn, '表格操作列找不到「历史」按钮').toBeTruthy()
  btn!.click()
  await m.flush()
  return document.body.querySelector('[aria-label="执行历史"]') as HTMLElement | null
}

describe('计划任务 · 执行历史', () => {
  // 用例失败时 cleanup 不会跑到：Teleport 的 DOM 会遗留到下一个用例，
  // 让后一个用例读到旧弹窗而误判。统一在afterEach 里清干净。
  afterEach(() => { document.body.innerHTML = '' })

  it('点「历史」按契约路径请求，并渲染真实记录与任务输出深链', async () => {
    const m = await mountView({
      component: CronView,
      perms: PERMS,
      caps: capsAllOk(),
      routes: {
        [API.cron.jobs()]: [job()],
        [API.cron.templates()]: [],
        [API.cron.runs('backup-db')]: runs(),
      },
    })

    const dialog = await clickHistory(m)
    expect(dialog, 'Teleport 到 body 的历史弹窗没渲染（浮层塞进条件块内会静默不出）').toBeTruthy()
    expect(m.fake.calls.find((c) => c.method === 'GET' && c.url === API.cron.runs('backup-db')),
      '没有按契约路径 GET /cron/jobs/{id}/runs').toBeTruthy()

    const table = dialog!.querySelector('.history-table')
    expect(table, '有记录时必须渲染历史表格').toBeTruthy()
    const text = dialog!.textContent ?? ''
    expect(text).toContain('成功 · exit 0')
    expect(text).toContain('失败 · exit 3')
    expect(text).toContain('1m') // 真实耗时，不伪造
    const links = Array.from(dialog!.querySelectorAll('a[href*="task="]'))
    expect(links.length, '每条记录都要能点开任务中心输出').toBe(2)
    expect(links[0].getAttribute('href')).toContain('task=7')
    expect(links[1].getAttribute('href')).toContain('task=6')

    m.fake.assertClean(); m.cleanup()
  })

  it('空历史如实空态，并把「自动执行不记录」讲清楚', async () => {
    const m = await mountView({
      component: CronView,
      perms: PERMS,
      caps: capsAllOk(),
      routes: {
        [API.cron.jobs()]: [job()],
        [API.cron.templates()]: [],
        [API.cron.runs('backup-db')]: [],
      },
    })

    const dialog = await clickHistory(m)
    expect(dialog).toBeTruthy()
    expect(dialog!.querySelector('.history-table'), '空历史不得渲染空表格').toBeNull()
    const text = dialog!.textContent ?? ''
    expect(text).toContain('暂无执行记录')
    expect(text).toContain('系统 crontab 自动执行不经过面板')

    m.fake.assertClean(); m.cleanup()
  })

  it('请求失败时错误落在弹窗内，不写页面级 error 后假装无事', async () => {
    const m = await mountView({
      component: CronView,
      perms: PERMS,
      caps: capsAllOk(),
      routes: {
        [API.cron.jobs()]: [job()],
        [API.cron.templates()]: [],
        [API.cron.runs('backup-db')]: fakeError(500, 90001, 'boom'),
      },
    })

    const dialog = await clickHistory(m)
    expect(dialog).toBeTruthy()
    const err = dialog!.querySelector('.err-bar')
    expect(err, '弹窗内必须有错误条，否则用户只看到「点了没反应」').toBeTruthy()
    // errorText 对 500 统一压成中性文案：断言实际显示的那句，不编造后端细节
    expect(err!.textContent).toContain('请求失败')

    m.fake.assertClean(); m.cleanup()
  })
})
