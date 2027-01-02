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

describe('版本面板 · 检查更新不闪烁', () => {
  it('已有结果时重新检查：旧结果保留，结果区不出现「检查中…」占位', async () => {
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    m = await mountView({
      component: TopbarMaintenance,
      routes: {
        [API.version()]: { app: '0.1.0' },
        [API.settings.get()]: INSTALL,
        [API.system.upgradeCheck()]: async () => {
          calls++
          if (calls === 1) return check(false)
          await gate
          return check(true)
        },
      },
    })
    // 首屏 onMounted 已做第 1 次检查（返回「已是最新」）
    await m.flush()
    await m.flush()
    const chip = document.querySelector('.ver-chip') as HTMLButtonElement
    chip.click() // 打开面板 → 触发第 2 次检查（挂在 gate 上）
    await m.flush()
    const p = document.querySelector('.ver-panel') as HTMLElement
    // 检查进行中：旧结果仍在（.vp-note.ok「已是最新」），结果区不显示「检查中…」占位。
    // 按钮文案变「检查中…」是预期，不算结果区闪烁。
    expect(p.querySelector('.vp-note.ok')?.textContent ?? '').toContain('已是最新')
    const notes = [...p.querySelectorAll('.vp-note')].map((n) => (n.textContent ?? '').trim())
    expect(notes.some((t) => t === '检查中…')).toBe(false)
    release()
    await m.flush()
    await m.flush()
    expect(p.textContent ?? '').toContain('有新版本')
  })

  it('检查失败（网络/被墙）不清旧角标：保留上次成功的「有新版本」结论', async () => {
    let calls = 0
    m = await mountView({
      component: TopbarMaintenance,
      routes: {
        [API.version()]: { app: '0.1.0' },
        [API.settings.get()]: INSTALL,
        [API.system.upgradeCheck()]: () => {
          calls++
          return calls === 1 ? check(true) : { ...check(false), error: '检查失败：请求超时' }
        },
      },
    })
    await m.flush()
    await m.flush()
    const chip = document.querySelector('.ver-chip') as HTMLButtonElement
    expect(chip.querySelector('.up-dot')).toBeTruthy() // 首屏成功 → 亮角标
    chip.click() // 打开面板 → 第 2 次检查失败
    await m.flush()
    await m.flush()
    expect(document.querySelector('.ver-chip .up-dot')).toBeTruthy() // 角标不被一次失败熄灭
    const p = document.querySelector('.ver-panel') as HTMLElement
    expect(p.textContent ?? '').toContain('检查失败')
  })
})
