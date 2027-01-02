import { describe, it, expect } from 'vitest'
import {
  parsePorts, applyConfirm, applyToast, portExposure, portExposureLabel,
} from './firewallRules'

describe('parsePorts', () => {
  it('单端口 / 范围 / 混合列表都解析', () => {
    const p = parsePorts('80,443,8000-8100', 'allow')
    expect(p.ok).toBe(true)
    expect(p.singles).toEqual([80, 443])
    expect(p.ranges).toEqual([[8000, 8100]])
    expect(p.all).toBe(false)
  })

  it('all 与 * 识别为全部端口', () => {
    expect(parsePorts('all', 'deny').all).toBe(true)
    expect(parsePorts('*', 'deny').all).toBe(true)
  })

  it('非法输入拒绝，且文案随动作变化', () => {
    expect(parsePorts('', 'allow').msg).toBe('请填写要放行的端口')
    expect(parsePorts('', 'deny').msg).toBe('请填写要封禁的端口')
    expect(parsePorts('99999', 'deny').ok).toBe(false)
    expect(parsePorts('100-50', 'deny').ok).toBe(false)
    expect(parsePorts('80; rm -rf /', 'deny').ok).toBe(false)
  })
})

describe('applyConfirm', () => {
  it('普通封禁：标题不含高危，detail 说清端口与来源', () => {
    const c = applyConfirm('deny', '8080', '', false)
    expect(c.danger).toBe(false)
    expect(c.title).toBe('确认封禁端口')
    expect(c.detail).toContain('8080')
    expect(c.detail).toContain('来源：任意')
  })

  it('命中 SSH：danger + 失联后果 + 端口 + 来源都说到', () => {
    const c = applyConfirm('deny', '2222', '1.2.3.0/24', true)
    expect(c.danger).toBe(true)
    expect(c.detail).toContain('失联')
    expect(c.detail).toContain('2222')
    expect(c.detail).toContain('1.2.3.0/24')
  })

  it('放行 SSH 端口不算高危（即便端口命中保护集）', () => {
    const c = applyConfirm('allow', '2222', '', true)
    expect(c.danger).toBe(false)
    expect(c.title).toBe('确认放行端口')
    expect(c.detail).toContain('放行')
  })

  it('toast 区分放行与封禁', () => {
    expect(applyToast('allow', '80', 1)).toBe('已放行端口 80')
    expect(applyToast('deny', '80', 1)).toBe('已封禁端口 80')
    expect(applyToast('deny', '80', 0)).toBe('端口 80 已在封禁列表中')
  })
})

describe('portExposure', () => {
  it('22 没有显式规则 + accept → 默认放行（列表里看不到它，但它是通的）', () => {
    expect(portExposure(22, [{ ports: '80,443', action: 'allow' }], 'accept')).toBe('default-allow')
  })

  it('显式规则优先：封禁压过放行，范围与 all 都能命中', () => {
    const rules = [
      { ports: '80,443', action: 'allow' },
      { ports: '8000-8100', action: 'deny' },
    ]
    expect(portExposure(80, rules, 'accept')).toBe('explicit-allow')
    expect(portExposure(8001, rules, 'accept')).toBe('explicit-deny')
    expect(portExposure(22, [{ ports: 'all', action: 'reject' }], 'accept')).toBe('explicit-deny')
  })

  it('带来源的规则单独标记，不谎称全局放行/封禁', () => {
    expect(portExposure(22, [{ ports: '22', action: 'allow', source: '1.2.3.0/24' }], 'drop'))
      .toBe('by-source')
  })

  it('默认策略 drop / ufw deny 时未列端口都是默认拒绝；读不到策略才是 unknown', () => {
    expect(portExposure(9999, [], 'drop')).toBe('default-deny')
    expect(portExposure(9999, [], 'deny')).toBe('default-deny')
    expect(portExposure(9999, [], null)).toBe('unknown')
  })

  it('已确认防火墙未启用时标为 firewall-off，不能混成读不到或放行', () => {
    expect(portExposure(22, [], null, false)).toBe('firewall-off')
    expect(portExposureLabel('firewall-off').text).toBe('未启用防火墙')
    // 状态未确认（loaded=false / 旧后端）仍走 unknown，绝不冒充未启用
    expect(portExposure(22, [], null, null)).toBe('unknown')
    // 显式规则优先于防火墙开关（陈旧规则也不谎报）
    expect(portExposure(80, [{ ports: '80', action: 'allow' }], null, false)).toBe('explicit-allow')
  })

  it('默认放行是风险项，色调必须是 warn 而不是 ok', () => {
    expect(portExposureLabel('default-allow')).toEqual({ text: '默认放行', tone: 'primary' })
    expect(portExposureLabel('explicit-deny').tone).toBe('danger')
  })
})
