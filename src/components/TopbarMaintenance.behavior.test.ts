// @vitest-environment jsdom
/**
 * 版本面板：升级与重装同源（都指向最新发行版），不能在「有新版本」时并排出现两份入口。
 * 判据落在真实挂载后的 DOM：有更新 → 只有执行升级；已是最新 → 只有重装最新版。
 */
import { afterEach, describe, expect, it } from 'vitest'
import TopbarMaintenance from './TopbarMaintenance.vue'
import { API } from '@/api/endpoints'
import { mountView, type Mounted } from '@/test/mount'

let m: Mounted | null = null
afterEach(() => {
  m?.cleanup()
  m = null
})

const INSTALL = {
  deployment: {
    installation: { can_upgrade: true, can_restart: true, upgrade_blocked_reason: null },
  },
}

function check(available: boolean) {
  return {
    current: '0.1.0',
    latest: available ? '0.2.0' : '0.1.0',
    latest_tag: available ? 'v0.2.0' : 'v0.1.0',
    available,
    prerelease: false,
    published_at: null,
    source: 'github' as const,
    supported: true,
    checked_at: 0,
    error: null,
  }
}

async function openPanel(available: boolean): Promise<HTMLElement> {
  m = await mountView({
    component: TopbarMaintenance,
    routes: {
      [API.version()]: { app: '0.1.0' },
      [API.settings.get()]: INSTALL,
      [API.system.upgradeCheck()]: check(available),
    },
  })
  const chip = document.querySelector('.ver-chip') as HTMLButtonElement
  chip.click()
  await m.flush()
  m.fake.assertClean()
  return document.querySelector('.ver-panel') as HTMLElement
}

describe('版本面板：升级 / 重装不并排', () => {
  it('有新版本：只给「执行升级」，不出现「重装最新版」', async () => {
    const p = await openPanel(true)
    expect(p.querySelector('.vp-upgrade')).toBeTruthy()
    expect(p.querySelector('.vp-reinstall')).toBeNull()
  })

  it('已是最新：只给「重装最新版」，不出现「执行升级」', async () => {
    const p = await openPanel(false)
    expect(p.querySelector('.vp-reinstall')).toBeTruthy()
    expect(p.querySelector('.vp-upgrade')).toBeNull()
  })
})
