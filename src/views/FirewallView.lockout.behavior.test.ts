// @vitest-environment jsdom
// 防火墙白名单模型的真实挂载行为测试。
// 判据全部来自 DOM 与 POST body —— 只允许放行、没有动作下拉/迁移行、
// 删除放行即禁用，这些都要在真 DOM 上验证，不能只查源码字符串。
import { describe, it, expect, beforeEach } from 'vitest'
import FirewallView from './FirewallView.vue'
import { mountView, capsAllOk, type Mounted } from '@/test/mount'
import { API } from '@/api/endpoints'
import { withToastHost, clearToasts, toastTexts, buttonByText, setInput } from '@/test/toastHarness'
import { fakeError } from '@/test/apiFake'

const PERMS = ['firewall.manage', 'system.view', 'system.manage']

interface ApplyBody {
  rules: Array<{ ports: string; protocol: string; action: string }>
  new_ssh_port?: number
}

interface RuleDto {
  id: string; ports: string; protocol: string; action: string
  direction: string; source: string | null; comment: string | null; panel_managed: boolean
}

const OK_BODY = { added: 1, removed: 0, unchanged: 0, warnings: [] }

async function setup(
  protectedPorts: number[] = [],
  postResponse: Record<string, unknown> = OK_BODY,
  effectivePort: number | null = protectedPorts.length ? protectedPorts[protectedPorts.length - 1] : null,
  rules: RuleDto[] = [],
  listeningPorts: number[] = [22, 80, 4443],
): Promise<Mounted> {
  return mountView({
    component: withToastHost(FirewallView),
    caps: capsAllOk(),
    perms: PERMS,
    routes: {
      [API.firewall.rules()]: (c) => c.method === 'POST'
        ? postResponse
        : { backend: 'nftables', active: true, rules, protected_ports: protectedPorts,
            effective_ssh_port: effectivePort,
            default_policy: 'drop', listening_ports: listeningPorts },
      [API.firewall.fail2ban()]: { available: false, active: false, jails: [] },
    },
  })
}

function rule(over: Partial<RuleDto> = {}): RuleDto {
  return {
    id: 'p1', ports: '80', protocol: 'tcp', action: 'allow',
    direction: 'in', source: null, comment: null, panel_managed: true, ...over,
  }
}

function portsInput(m: Mounted): HTMLInputElement {
  const el = m.host.querySelector<HTMLInputElement>('input[placeholder^="80,443"]')
  if (!el) throw new Error('找不到端口输入框')
  return el
}

async function prepare(m: Mounted): Promise<void> {
  buttonByText(m.host, '应用').click()
  await m.flush()
}

function dlg(): HTMLElement {
  const el = document.querySelector<HTMLElement>('.mask')
  if (!el) throw new Error('确认框未出现')
  return el
}

function lastBody(m: Mounted): ApplyBody {
  return m.fake.lastBody(API.firewall.rules(), 'POST') as ApplyBody
}

beforeEach(clearToasts)

describe('防火墙白名单模型（真挂载）', () => {
  it('入站生效状态：默认拒绝下只有显式放行的端口可达，监听端口为只读观察值', async () => {
    const m = await setup([22])
    const card = m.host.querySelector('.exposure-card')
    expect(card, '必须展示入站生效状态区').not.toBeNull()
    expect(card!.textContent).toContain('拒绝（drop）')
    expect(card!.textContent).toContain('不显式允许即禁用')
    expect(card!.textContent, '必须声明这些不是可删规则').toContain('只读')
    expect(card!.textContent, '必须声明这些不是可删规则').toContain('不对应规则')
    expect(card!.querySelector('.sec-head .hint-tip'), '端口两态说明应放在标题旁气泡里').not.toBeNull()
    const chips = [...card!.querySelectorAll('.exposure-chip')].map(x => x.textContent?.trim() ?? '')
    expect(chips.some(t => t.startsWith('22')), '22 应作为只读监听端口展示').toBe(true)
    m.fake.assertClean(); m.cleanup()
  })

  it('改端口后仍被监听的旧 SSH 端口：默认拒绝下不再作为「记录」展示', async () => {
    const m = await setup([22, 2222], OK_BODY, 2222, [rule({ id: 'sshallow2222', ports: '2222' })],
      [22, 2222, 80])
    const card = m.host.querySelector('.exposure-card')!
    const chips = [...card.querySelectorAll('.exposure-chip')].map(x => ({
      port: x.querySelector('.mono')?.textContent?.trim() ?? '',
      text: x.textContent?.trim() ?? '',
    }))
    expect(chips.some(c => c.port === '22'), '旧 SSH 端口已被默认拒绝，不该再占一条记录').toBe(false)
    expect(chips.find(c => c.port === '2222')?.text, '当前生效 SSH 端口仍要展示放行状态').toContain('显式放行')
    expect(chips.find(c => c.port === '80')?.text, '非 SSH 的未放行服务仍要如实展示').toContain('默认拒绝')
    m.fake.assertClean(); m.cleanup()
  })

  it('模型说明收进标题旁气泡：常驻说明不再占版面，点开气泡仍能读到两态与快照回滚', async () => {
    const m = await setup([22])
    // 常驻说明段落与风险横幅已收走
    expect(m.host.querySelector('.exposure-hint')).toBeNull()
    expect(m.host.querySelector('.risk')).toBeNull()
    expect(m.host.textContent).not.toContain('白名单模型')

    const tips = [...m.host.querySelectorAll<HTMLButtonElement>('.card .sec-head .hint-tip')]
    const rulesTip = tips.find(b => (b.getAttribute('aria-label') ?? '').includes('端口规则说明'))
    const exposureTip = tips.find(b => (b.getAttribute('aria-label') ?? '').includes('入站生效状态说明'))
    expect(rulesTip, '端口规则标题旁必须有说明气泡').not.toBeUndefined()
    expect(exposureTip, '入站生效状态标题旁必须有说明气泡').not.toBeUndefined()

    rulesTip!.click()
    await m.flush()
    const rulesBubble = document.body.querySelector('.hint-tip-bubble')
    expect(rulesBubble?.textContent).toContain('端口只有放行与未放行')
    expect(rulesBubble?.textContent).toContain('失败全程回滚')
    rulesTip!.click()
    await m.flush()

    exposureTip!.click()
    await m.flush()
    const bubble = document.body.querySelector('.hint-tip-bubble')
    expect(bubble?.textContent, '必须说清端口只有放行/未放行两态').toContain('白名单模型')
    expect(bubble?.textContent).toContain('删除放行记录后该端口立即不可访问')
    exposureTip!.click()
    await m.flush()
    expect(document.body.querySelector('.hint-tip-bubble')).toBeNull()
    m.fake.assertClean(); m.cleanup()
  })

  it('表单只有放行：没有动作下拉、没有迁移行，POST 只带 allow 且不带 new_ssh_port', async () => {
    const m = await setup()
    expect(m.host.querySelector('select.fw-action'), '不应再有 deny/reject 下拉').toBeNull()
    expect(m.host.querySelector('.migrate-row'), '表单不应再有迁移输入行').toBeNull()

    setInput(portsInput(m), '8080')
    await m.flush()
    await prepare(m)
    expect(dlg().textContent).toContain('确认放行端口')
    buttonByText(document, '确定').click()
    await m.flush()

    const body = lastBody(m)
    expect(body.rules[0].action).toBe('allow')
    expect(body.rules[0].ports).toBe('8080')
    expect(body.new_ssh_port, '白名单表单不带迁移端口').toBeUndefined()
    expect(toastTexts().some(t => t.includes('8080'))).toBe(true)
    m.fake.assertClean(); m.cleanup()
  })

  it('放行当前 SSH 端口也只是普通放行，不弹高危迁移确认', async () => {
    const m = await setup([22, 2222])
    setInput(portsInput(m), '2222')
    await m.flush()
    expect(m.host.querySelector('.migrate-row')).toBeNull()

    await prepare(m)
    expect(dlg().textContent).toContain('确认放行端口')
    expect(dlg().querySelector('.btn-danger')).toBeNull()
    buttonByText(document, '确定').click()
    await m.flush()

    expect(lastBody(m).new_ssh_port).toBeUndefined()
    m.fake.assertClean(); m.cleanup()
  })

  it('后端拒绝时显示中文原因，而不是「已有同名资源」', async () => {
    const reason = '端口 8080 被你手动添加的封禁规则挡住，面板不会删除用户手写规则'
    const m = await mountView({
      component: withToastHost(FirewallView),
      caps: capsAllOk(),
      perms: PERMS,
      routes: {
        [API.firewall.rules()]: (c) => c.method === 'POST'
          ? fakeError(409, 10005, reason)
          : { backend: 'nftables', active: true, rules: [], default_policy: 'drop', listening_ports: [] },
        [API.firewall.fail2ban()]: { available: false, active: false, jails: [] },
      },
    })
    setInput(portsInput(m), '8080')
    await m.flush()
    await prepare(m)
    buttonByText(document, '确定').click()
    await m.flush()

    const errBar = m.host.querySelector('.err-bar, .err')
    expect(errBar?.textContent, '必须显示后端给的中文原因').toContain('手动添加')
    expect(errBar?.textContent, '不能显示与场景无关的重名文案').not.toContain('已有同名资源')
    m.fake.assertClean(); m.cleanup()
  })

  it('当前生效 SSH 端口的放行不能直接删：按钮置灰并指引去安全页迁移', async () => {
    const m = await setup([22], OK_BODY, 22, [rule({ id: 'sshallow22', ports: '22' })])
    const del = m.host.querySelector<HTMLButtonElement>('button.danger')
    expect(del, '必须有删除按钮（其余面板规则仍可删）').not.toBeNull()
    expect(del!.disabled, '删 SSH 的 allow 会当场失联，必须禁用').toBe(true)
    expect(del!.title).toContain('安全')
    expect(del!.title).toContain('修改 SSH 端口')
    m.fake.assertClean(); m.cleanup()
  })
})
