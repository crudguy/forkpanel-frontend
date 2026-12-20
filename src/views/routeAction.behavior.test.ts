// @vitest-environment jsdom
/**
 * 命令面板动作直达（J5）的最后一环：路由 query 到弹窗真打开。
 *
 * commandPalette 的测试只证明"点了会跳到 ?action=xxx"，CommandPalette 的行为测试
 * 只证明"跳了"，都不证明目标页接住了参数——若某个视图漏写 watch，前面全绿、
 * 用户点了却什么也不发生。这里真挂载三个目标页，验证弹窗确实出现。
 *
 * ⚠ 非法 action 一并钉住：watch 若写成"只要 query.action 非空就打开"，会把
 * 手改 URL / 别处误传的参数当成指令，弹窗乱弹。
 */
import { describe, it, expect } from 'vitest'
import type { Component } from 'vue'
import SitesView from './SitesView.vue'
import CertsView from './CertsView.vue'
import BackupsView from './BackupsView.vue'
import { mountView, capsAllOk, type Mounted } from '@/test/mount'
import { API } from '@/api/endpoints'

const PERMS = [
  'site.view', 'ssl.manage', 'system.view', 'db.view',
  'backup.view', 'backup.manage',
]

/** 三页共同的只读入口；写端点本用例不触发，不必登记。 */
const READS = {
  [API.sites.list()]: [],
  [API.sites.root()]: { site_root: '/var/www' },
  [API.certs.list()]: [],
  [API.certs.renewSweep()]: { last_at: 0, last_queued: 0, next_at: 0 },
  [API.dns.creds()]: { items: [] },
  [API.backups.list()]: [],
  [API.db.connections()]: [],
}

function mountAt(component: Component, action?: string): Promise<Mounted> {
  return mountView({
    component,
    caps: capsAllOk(),
    perms: PERMS,
    query: action === undefined ? {} : { action },
    routes: READS,
  })
}

describe('命令面板动作直达 · 目标页接住 ?action=', () => {
  it('new-site → 网站页打开新建站点弹窗', async () => {
    const m = await mountAt(SitesView, 'new-site')
    expect(document.querySelector('.site-modal'), '?action=new-site 没打开建站弹窗').not.toBeNull()
    m.cleanup()
  })

  it('issue-cert → 证书页打开申请证书弹窗', async () => {
    const m = await mountAt(CertsView, 'issue-cert')
    expect(
      document.querySelector('[role="dialog"][aria-label="申请证书"]'),
      '?action=issue-cert 没打开申请弹窗',
    ).not.toBeNull()
    m.cleanup()
  })

  it('new-plan → 备份页打开新建计划弹窗（v-show 要真的可见）', async () => {
    const m = await mountAt(BackupsView, 'new-plan')
    // v-show 挂在外层 .mask 上，不在 .new-plan-modal 本身——查错节点会恒绿。
    const mask = m.host.querySelector<HTMLElement>('.new-plan-modal')?.closest<HTMLElement>('.mask')
    expect(mask, '?action=new-plan 没渲染备份计划弹窗').not.toBeNull()
    expect(mask!.style.display, 'v-show 弹窗被隐藏').not.toBe('none')
    m.cleanup()
  })

  it('未知 action 不误开弹窗（watch 不得写成"非空就开"）', async () => {
    const site = await mountAt(SitesView, 'bogus')
    expect(document.querySelector('.site-modal')).toBeNull()
    site.cleanup()

    const cert = await mountAt(CertsView, 'bogus')
    expect(document.querySelector('[role="dialog"][aria-label="申请证书"]')).toBeNull()
    cert.cleanup()

    const backup = await mountAt(BackupsView, 'bogus')
    const mask = backup.host.querySelector('.new-plan-modal')!.closest<HTMLElement>('.mask')!
    expect(mask.style.display).toBe('none')
    backup.cleanup()
  })
})
