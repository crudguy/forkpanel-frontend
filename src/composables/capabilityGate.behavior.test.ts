// @vitest-environment jsdom
// 2026-12-19 复盘 F4：把能力位门控从「源码字符串镜像」补成真 store 行为断言。
//
// capabilitySync.test.ts 用读源码文本断言 `auth.supported(CAP.X)` 出现次数，能挡住
// "接线被删"，但证明不了"打掉能力位后用户实际看到灰态/原因"。这里用真 Pinia store
// 验证门控链：能力位 supported=false ⇒ supported()/enabled() 同时 false、whyDisabled()
// 透出可执行原因；权限点缺失也独立置灰。三者合起来才是"菜单/按钮/空态同灰"的判据。
import { describe, it, expect } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { capsAllOk } from '@/test/mount'
import { CAP, type CapabilityMap } from '@/api/types'
import { useAuthStore } from '@/stores/auth'

const ALL_PERMS = [
  'system.view', 'system.manage', 'site.view', 'service.view', 'db.view',
  'container.view', 'backup.view', 'file.read', 'firewall.manage',
  'security.manage', 'cron.view', 'task.view', 'log.view', 'audit.view',
  'terminal.manage', 'user.manage', 'settings.manage', 'expose.manage',
]

function store(caps: CapabilityMap, perms: string[] = ALL_PERMS) {
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.capabilities = caps
  auth.me = { user: 'tester', role: 'admin', permissions: perms,
    allowed_roots: ['/'], tier: 'standard' }
  return auth
}

// 高频条件位 + 其菜单/操作对应的权限点：打掉任一位，整条门控链必须同时转灰。
const GATES: Array<[string, string, string]> = [
  [CAP.SERVICE_MANAGE, 'service.view', 'SERVICE_MANAGE'],
  [CAP.FIREWALL_MANAGE, 'firewall.manage', 'FIREWALL_MANAGE'],
  [CAP.SSL_ACME, 'site.view', 'SSL_ACME'],
]

describe('能力位门控链：打掉能力位 → supported/enabled/whyDisabled 同灰', () => {
  for (const [cap, perm, label] of GATES) {
    it(`${label}：能力位到位时放行，打掉后 supported 与 enabled 同时 false`, () => {
      const ok = store(capsAllOk())
      expect(ok.supported(cap)).toBe(true)
      expect(ok.enabled(cap, perm)).toBe(true)
      expect(ok.whyDisabled(cap, perm)).toBeNull()

      const off = store(capsAllOk({ [cap]: { supported: false, reason: 'need_nginx' } }))
      expect(off.supported(cap)).toBe(false)
      expect(off.enabled(cap, perm)).toBe(false)
      // 置灰原因必须透出后端的可执行归因（unsupportedReason 已把 need_nginx 映射成
      // 具体中文），而不是笼统兜底句「当前环境不支持此功能」。
      const why = off.whyDisabled(cap, perm) ?? ''
      expect(why.startsWith('当前环境不支持：')).toBe(true)
      expect(why).not.toBe('当前环境不支持此功能')
    })
  }

  it('能力位到位但权限点缺失时独立置灰（原因=权限不足）', () => {
    const auth = store(capsAllOk(), [])
    expect(auth.supported(CAP.FIREWALL_MANAGE)).toBe(true)  // 平台支持与权限无关
    expect(auth.enabled(CAP.FIREWALL_MANAGE, 'firewall.manage')).toBe(false)
    expect(auth.whyDisabled(CAP.FIREWALL_MANAGE, 'firewall.manage')).toBe('权限不足')
  })

  it('能力位与权限点都到位才放行（三者交叉的最后一种）', () => {
    const auth = store(capsAllOk())
    expect(auth.enabled(CAP.SERVICE_MANAGE, 'service.view')).toBe(true)
    expect(auth.whyDisabled(CAP.SERVICE_MANAGE, 'service.view')).toBeNull()
  })
})
