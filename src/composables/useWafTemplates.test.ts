/**
 * WAF 策略模板 composable 行为测试 + 视图接线守卫。
 *
 * 纯函数测试只能证明 tplFormToBody 对，挡不住「PATCH 漏接」「套用跳过 assertFresh」
 * 「视图里另写一份表单状态」这类接线退化——这里用真 composable 跑动作，并钉住模板绑定。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { ref } from 'vue'

const { closeMock } = vi.hoisted(() => ({ closeMock: vi.fn() }))
vi.mock('@/api/client', () => ({
  api: { post: vi.fn(), patch: vi.fn(), del: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))
vi.mock('@/composables/useModal', () => ({ useModal: () => ({ close: closeMock }) }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { API } = await import('@/api/endpoints')
const { useWafTemplates } = await import('./useWafTemplates')
const { applyTemplateBody } = await import('./siteWaf')
const { tplFormToBody } = await import('./wafTemplateModel')
import type { Site, WafTemplate } from '@/api/types'

const site = (p: Partial<Site> = {}): Site => ({
  id: 1, name: 'a.com', domains: ['a.com'], root: '/var/www/a', kind: 'static',
  enabled: true, waf_enabled: false, waf_profile: 'basic', waf_rate_per_sec: 0,
  waf_burst: 0, waf_conn_max: 0, upstreams: null, fpm: null,
  ip_allow: null, ip_deny: null, ...p,
}) as Site
const tpl = (p: Partial<WafTemplate> = {}): WafTemplate => ({
  id: 7, name: '标准防护', waf_profile: 'strict', rate_per_sec: 20, burst: 40,
  conn_max: 100, uri_rate_rules: [], conn_idle_timeout: 0, method_allow: [],
  ip_allow: ['1.2.3.4'], ip_deny: [], created_at: 0, updated_at: 0, ...p,
})

function deps(sitesIn: Site[] = [site()]) {
  return {
    sites: ref(sitesIn),
    canApply: ref(true),
    error: ref(''),
    assertFresh: vi.fn(async (_targets: Site[]) => true),
    reload: vi.fn(async () => {}),
  }
}

beforeEach(() => { vi.clearAllMocks() })

describe('useWafTemplates · 新建 / 编辑', () => {
  it('新建：POST create 送全字段，成功后关弹窗 + 重拉 + 提示', async () => {
    vi.mocked(api.post).mockResolvedValue({})
    const d = deps()
    const w = useWafTemplates(d)
    w.openCreateTpl()
    expect(w.editingTplId.value).toBeNull()
    w.tplForm.value = {
      name: '  博客防护  ', profile: 'strict', rate: 10, burst: 20, conn: 30,
      connIdle: 0, uriRules: [], methods: [],
      ipAllow: '1.2.3.4', ipDeny: '5.6.7.8',
    }
    await w.saveTpl()
    expect(api.post).toHaveBeenCalledWith(API.waf.templates.create(), tplFormToBody(w.tplForm.value))
    expect(closeMock).toHaveBeenCalled()
    expect(d.reload).toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('已新建模板')
    expect(w.tplSaving.value).toBe(false)
  })

  it('编辑：PATCH update(id) 全量替换，不退回 create', async () => {
    vi.mocked(api.patch).mockResolvedValue({})
    const d = deps()
    const w = useWafTemplates(d)
    w.openEditTpl(tpl())
    expect(w.editingTplId.value).toBe(7)
    expect(w.tplForm.value.ipAllow).toBe('1.2.3.4')
    await w.saveTpl()
    expect(api.patch).toHaveBeenCalledWith(API.waf.templates.update(7), tplFormToBody(w.tplForm.value))
    expect(api.post).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('已保存模板')
  })

  it('空名：只写字段错误，不发请求（与按钮 disabled 同判据）', async () => {
    const d = deps()
    const w = useWafTemplates(d)
    w.openCreateTpl()
    w.tplForm.value.name = '   '
    await w.saveTpl()
    expect(w.tplNameErr.value).toBe('模板名不能为空')
    expect(api.post).not.toHaveBeenCalled()
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('路径规则非法：拦在提交前（与站点 WAF 页同一校验），不发请求', async () => {
    const d = deps()
    const w = useWafTemplates(d)
    w.openCreateTpl()
    w.tplForm.value.name = 'x'
    w.tplForm.value.uriRules = [{ prefix: 'api', rate_per_sec: 5, burst: 0 }]
    await w.saveTpl()
    expect(w.tplError.value).toContain('必须以 / 开头')
    expect(api.post).not.toHaveBeenCalled()
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('服务端失败：错误留在弹窗里，saving 复位，不关弹窗', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('权限不足'))
    const d = deps()
    const w = useWafTemplates(d)
    w.openCreateTpl()
    w.tplForm.value.name = 'x'
    await w.saveTpl()
    expect(w.tplError.value).toBe('权限不足')
    expect(w.tplSaving.value).toBe(false)
    expect(closeMock).not.toHaveBeenCalled()
  })
})

describe('useWafTemplates · 删除', () => {
  it('删预设：DEL 后重拉并提示，清空确认态', async () => {
    vi.mocked(api.del).mockResolvedValue({})
    const d = deps()
    const w = useWafTemplates(d)
    w.delTpl.value = tpl()
    await w.doDelTpl()
    expect(api.del).toHaveBeenCalledWith(API.waf.templates.remove(7))
    expect(d.reload).toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('已删除模板 标准防护')
    expect(w.delTpl.value).toBeNull()
  })

  it('删除失败写页面错误条（弹窗自己的错误位遮不住页面级错误）', async () => {
    vi.mocked(api.del).mockRejectedValue(new Error('no perm'))
    const d = deps()
    const w = useWafTemplates(d)
    w.delTpl.value = tpl()
    await w.doDelTpl()
    expect(d.error.value).toBe('no perm')
  })
})

describe('useWafTemplates · 套用到站点', () => {
  it('默认全选且 assertFresh 在 POST 之前；逐站用 applyTemplateBody', async () => {
    const [a, b] = [site({ id: 1, name: 'a.com' }), site({ id: 2, name: 'b.com' })]
    vi.mocked(api.post).mockResolvedValue({})
    const d = deps([a, b])
    const w = useWafTemplates(d)
    w.openApplyTpl(tpl())
    expect([...w.applyPicks.value]).toEqual([1, 2])
    await w.doApplyTpl()
    expect(d.assertFresh).toHaveBeenCalledWith([a, b])
    expect(d.assertFresh.mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(api.post).mock.invocationCallOrder[0]!)
    expect(api.post).toHaveBeenNthCalledWith(1, API.sites.apply(), applyTemplateBody(a, tpl()))
    expect(api.post).toHaveBeenNthCalledWith(2, API.sites.apply(), applyTemplateBody(b, tpl()))
    expect(toast).toHaveBeenCalledWith('已将「标准防护」套用到 2 个站点')
    expect(closeMock).toHaveBeenCalled()
    expect(d.reload).toHaveBeenCalled()
  })

  it('只读账号 / 基线冲突都不发 POST', async () => {
    const d = deps()
    const w = useWafTemplates(d)
    w.openApplyTpl(tpl())
    d.canApply.value = false
    await w.doApplyTpl()
    expect(d.assertFresh).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()

    d.canApply.value = true
    d.assertFresh.mockResolvedValue(false)
    await w.doApplyTpl()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('一失败即停：后续站点不再下发，失败站点名写页面错误', async () => {
    const [a, b, c] = [1, 2, 3].map(id => site({ id, name: `s${id}.com` }))
    vi.mocked(api.post).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('失败'))
    const d = deps([a, b, c])
    const w = useWafTemplates(d)
    w.openApplyTpl(tpl())
    await w.doApplyTpl()
    expect(api.post).toHaveBeenCalledTimes(2)
    expect(d.error.value).toContain('s2.com')
    expect(w.applyBusy.value).toBe(false)
  })

  it('勾选含停用站点时如实提示只入库不下发', async () => {
    const d = deps([site({ id: 1, enabled: true }), site({ id: 2, enabled: false })])
    const w = useWafTemplates(d)
    w.openApplyTpl(tpl())
    expect(w.applyHasDisabled.value).toBe(true)
    w.togglePick(2)
    expect(w.applyHasDisabled.value).toBe(false)
    expect([...w.applyPicks.value]).toEqual([1])
  })
})

describe('WafView · 模板区接线守卫', () => {
  const SRC = readFileSync(new URL('../views/WafView.vue', import.meta.url), 'utf8')
  const SCRIPT = SRC.slice(0, SRC.indexOf('\n<template>'))
    .replace(/^[ \t]*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  const TEMPLATE = SRC.slice(SRC.indexOf('<template>'), SRC.lastIndexOf('</template>'))
  const count = (s: string, needle: string) => s.split(needle).length - 1

  it('模板状态与动作只从 useWafTemplates 接线一次，视图不再另写一份', () => {
    expect(count(SCRIPT, 'useWafTemplates(')).toBe(1)
    expect(SCRIPT).not.toContain('interface TplForm')
    expect(count(SCRIPT, 'async function saveTpl')).toBe(0)
    expect(count(SCRIPT, 'async function doApplyTpl')).toBe(0)
    expect(count(SCRIPT, 'useModal(')).toBe(0)
    expect(SCRIPT).toContain('assertFresh, reload: load')
  })

  it('模板仍绑定同一批名字（v-model / 开合 / 保存 / 套用 / 删除）', () => {
    for (const needle of [
      '@click="openCreateTpl"', '@click="openEditTpl(t)"', '@click="saveTpl"',
      '@click="doApplyTpl"', 'v-model="tplForm.name"', 'v-if="tplModalOpen"',
      'v-if="applyTpl"', '@click.self="closeTpl"', 'ref="tplBox"', 'ref="applyBox"',
      'v-for="s in sites"', 'applyPicks.has(s.id)', 'applyHasDisabled',
    ]) expect(TEMPLATE, needle).toContain(needle)
  })
})
