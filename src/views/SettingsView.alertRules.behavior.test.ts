// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import SettingsView from './SettingsView.vue'
import { API } from '@/api/endpoints'
import type { AlertRule, AlertRulesResp, SettingsReport } from '@/api/types'
import { fakeError } from '@/test/apiFake'
import { mountView, type Mounted } from '@/test/mount'
import { clearToasts, toastTexts, withToastHost } from '@/test/toastHarness'

const report: SettingsReport = {
  runtime: {
    endpoint: null, model: null, api_key_set: false,
    narrative: false, narrative_note: '', chat_context: false, chat_context_note: '',
  },
  deployment: {
    read_only: false, tier: 'standard', max_login_attempts: 5,
    session_idle: '30m', session_absolute: '12h', audit_retention_days: 90,
    audit_max_rows: 50000, localhost_only: true, db_daily_backup: true,
    db_synchronous: 'NORMAL', db_backup_keep: 7,
    installation: {
      app_version: '1.0.0', build: 'test', platform: 'linux', bin_path: '/usr/bin/panel',
      config_dir: '/etc/forkpanel', data_dir: '/var/lib/forkpanel', log_dir: '/var/log/forkpanel',
      service_manager: 'systemd', service_active: true, service_enabled: true,
      can_restart: false, can_upgrade: false, upgrade_blocked_reason: null,
    },
    hint: '',
  },
  reserved: { wired: false, note: '', values: {} },
}

function rules(): AlertRule[] {
  return [
    { event: 'backup.failed', enabled: true, min_interval_secs: 300 },
    { event: 'cert.failed', enabled: true, min_interval_secs: 300 },
    { event: 'job.failed', enabled: true, min_interval_secs: 300 },
    { event: 'login.lockout', enabled: true, min_interval_secs: 300 },
  ]
}

let m: Mounted | null = null
afterEach(() => {
  m?.cleanup()
  m = null
  document.body.innerHTML = ''
})

async function mountSettings(resp: AlertRulesResp | ReturnType<typeof fakeError>) {
  clearToasts()
  m = await mountView({
    component: withToastHost(SettingsView),
    perms: ['settings.manage', 'system.view', 'system.manage'],
    routes: {
      [API.settings.get()]: report,
      [API.system.publicIp()]: { public_ip: null },
      [API.system.alertRules()]: resp,
    },
  })
  return m
}

function saveButton(host: HTMLElement): HTMLButtonElement {
  const b = [...host.querySelectorAll('button')].find((e) => e.textContent?.includes('保存规则'))
  expect(b, '保存规则按钮必须真的渲染出来').toBeTruthy()
  return b as HTMLButtonElement
}

describe('设置页外部告警规则卡：真挂载行为', () => {
  it('GET 真的发出；四条事件渲染中文名；未配置通道时保存禁用并如实提示', async () => {
    const v = await mountSettings({ configured: false, rules: rules() })
    const rows = v.host.querySelectorAll('.alert-rule-table tbody tr')
    expect(rows.length).toBe(4)
    expect(rows[0].textContent).toContain('备份失败')
    expect(rows[3].textContent).toContain('登录失败锁定')
    expect(saveButton(v.host).disabled).toBe(true)
    expect(v.host.textContent).toContain('未配置外部告警通道')
    expect(v.fake.count(API.system.alertRules(), 'GET')).toBe(1)
    v.fake.assertClean()
  })

  it('已配置时改启停与窗口，保存 PUT 出完整四条规则', async () => {
    const v = await mountSettings({ configured: true, rules: rules() })
    const btn = saveButton(v.host)
    expect(btn.disabled).toBe(false)

    const cb = v.host.querySelector('.alert-rule-table tbody tr input[type="checkbox"]') as HTMLInputElement
    const setChecked = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')!.set!
    setChecked.call(cb, false)
    cb.dispatchEvent(new Event('input', { bubbles: true }))
    cb.dispatchEvent(new Event('change', { bubbles: true }))

    const num = v.host.querySelectorAll('.alert-rule-table tbody tr input[type="number"]')[1] as HTMLInputElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setValue.call(num, '60')
    num.dispatchEvent(new Event('input', { bubbles: true }))
    await v.flush()

    btn.click()
    await v.flush()

    expect(v.fake.count(API.system.alertRules(), 'PUT')).toBe(1)
    const body = v.fake.lastBody(API.system.alertRules(), 'PUT') as { rules: AlertRule[] }
    expect(body.rules.length).toBe(4)
    expect(body.rules[0].enabled).toBe(false)
    expect(body.rules[1].min_interval_secs).toBe(60)
    expect(toastTexts()).toContain('告警规则已保存')
    v.fake.assertClean()
  })

  it('GET 失败只在卡片内提示，不伪造规则行', async () => {
    const v = await mountSettings(fakeError(400, 10001, 'invalid input', { reason: '告警配置读取失败' }))
    expect(v.host.querySelectorAll('.alert-rule-table tbody tr').length).toBe(0)
    expect(v.host.textContent).toContain('告警配置读取失败')
    expect(saveButton(v.host).disabled).toBe(true)
    v.fake.assertClean()
  })
})
