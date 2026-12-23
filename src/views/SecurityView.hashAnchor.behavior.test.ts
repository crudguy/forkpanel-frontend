// @vitest-environment jsdom
/**
 * 安全基线页 `#mfa-card` 深链定位的真挂载行为测试。
 *
 * 背景：概览「部署就绪」的「owner 已启用 MFA」与「需要关注」的「当前用户未启用 MFA」
 * 都直达 `/firewall/baseline#mfa-card`（两步验证 MFA 模块）。由于 #mfa-card 在
 * v-else-if="!loadFailed" 内、异步 load 完成后才渲染，路由 scrollBehavior 触发时
 * 锚点 DOM 尚不存在，SecurityView 必须在数据就绪后补一次 scrollIntoView。
 *
 * 判据走真实 DOM：#mfa-card 存在且其 scrollIntoView 被调用；无 hash 时不调用。
 * 负向对照：若 load 末尾不调 scrollToHash，首例会转红。
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import SecurityView from '@/views/SecurityView.vue'
import { mountView, capsAllOk, type Mounted } from '@/test/mount'
import { API } from '@/api/endpoints'

let m: Mounted | null = null
let rafStub: ReturnType<typeof vi.spyOn> | null = null

afterEach(() => {
  m?.cleanup(); m = null
  rafStub?.mockRestore(); rafStub = null
  vi.unstubAllGlobals()
})

/** jsdom 无 scrollIntoView / requestAnimationFrame 的可靠时序，这里同步化便于断言。 */
function installScrollSpy(): { spy: ReturnType<typeof vi.fn>; restore: () => void } {
  const spy = vi.fn()
  const proto = Element.prototype as unknown as { scrollIntoView?: (...a: unknown[]) => void }
  const had = Object.prototype.hasOwnProperty.call(proto, 'scrollIntoView')
  const prev = proto.scrollIntoView
  proto.scrollIntoView = spy
  rafStub = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    cb(0)
    return 0
  })
  return {
    spy,
    restore: () => {
      if (had) proto.scrollIntoView = prev
      else delete proto.scrollIntoView
    },
  }
}

async function mountWithHash(hash: string) {
  m = await mountView({
    component: SecurityView,
    hash,
    perms: ['security.manage', 'system.view', 'system.manage', 'firewall.manage'],
    caps: capsAllOk(),
    routes: {
      [API.security.baseline()]: [],
      [API.security.sessions()]: { sessions: [] },
      [API.security.sshPort()]: { effective: 22, explicit: false, source_file: '', configured: [], sshd_present: true },
      [API.security.sshLogins()]: { rows: [], total: 0, source: 'journald', truncated: false },
    },
  })
  return m
}

describe('SecurityView · #mfa-card 深链定位', () => {
  it('带 #mfa-card 进入时，两步验证 MFA 卡片存在且其 scrollIntoView 被调用', async () => {
    // 在挂载前挂 spy：#mfa-card 是异步渲染的，挂载时还不存在
    const { spy, restore } = installScrollSpy()
    try {
      await mountWithHash('#mfa-card')
      const card = document.getElementById('mfa-card')
      expect(card, '两步验证 MFA 卡片应渲染').toBeTruthy()
      expect(card?.textContent).toContain('两步验证（MFA）')
      expect(spy, '深链应把 MFA 卡片滚入视口').toHaveBeenCalled()
    } finally {
      restore()
    }
  })

  it('无 hash 时不触发 scrollIntoView（普通进入不擅自滚动）', async () => {
    const { spy, restore } = installScrollSpy()
    try {
      await mountWithHash('')
      expect(document.getElementById('mfa-card')).toBeTruthy()
      expect(spy).not.toHaveBeenCalled()
    } finally {
      restore()
    }
  })
})
