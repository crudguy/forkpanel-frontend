// @vitest-environment jsdom
/**
 * 颜色模式「跟浏览器走、不跟账号走」的真挂载行为测试（2026-12-23 裁决）。
 *
 * 复现用户反馈的真实场景：登录页选了浅色 → 登录成功触发 auth.loadMe() →
 * 账号偏好同步带回服务端旧值 theme='dark' → 过去这里会把浅色覆盖回深色，
 * 用户感觉「选了没生效」。现在主题是浏览器级：登录页选的必须一路保持到登录后。
 *
 * 判据走真实 DOM（data-theme）+ localStorage + themeMode 单例，不读源码字符串：
 * ① 登录页点「浅色」→ 立即生效；
 * ② loadMe() 拉回服务端旧 theme='dark' → 仍是浅色，且不对 preferences 发 PATCH；
 * ③ 未表态时默认 'system'（跟浏览器/系统外观走）。
 * 负向对照：若 useDisplayPrefs 重新 applyThemeMode(r.theme)，② 会转红。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import LoginView from '@/views/LoginView.vue'
import { API } from '@/api/endpoints'
import { applyThemeMode, themeMode, THEME_OPTIONS } from '@/composables/theme'
import { mountView, type Mounted } from '@/test/mount'

let m: Mounted | null = null

beforeEach(() => {
  localStorage.clear()
  applyThemeMode('system')
  document.documentElement.dataset.theme = ''
})

afterEach(() => {
  m?.cleanup(); m = null
  applyThemeMode('system')
  localStorage.clear()
})

function themeButton(text: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll<HTMLButtonElement>('.theme-seg button')]
    .find((b) => b.textContent?.trim() === text)
  if (!btn) throw new Error(`登录页找不到主题按钮「${text}」（定位失效会静默空集通过）`)
  return btn
}

/** 服务端带着用户过去保存的深色主题；其余偏好为空，聚焦主题这一字段。 */
const SERVER_PREFS = {
  time_mode: null, theme: 'dark', density: null,
  hidden_cols: {}, page_sizes: {}, nav_collapsed: null, todo_ignores: [],
}

async function mountLogin() {
  m = await mountView({
    component: LoginView,
    routes: {
      [API.auth.status()]: { needs_bootstrap: false, token_active: false },
      [API.auth.me()]: { user: 'admin', role: 'admin', permissions: ['system.view'], allowed_roots: ['/'], tier: 'standard' },
      [API.system.capabilities()]: { platform: {}, features: {}, limits: {} },
      [API.preferences.self()]: SERVER_PREFS,
    },
  })
  await m.flush()
  return m
}

describe('LoginView · 颜色模式浏览器级（不跟账号走）', () => {
  it('登录页选浅色 → 登录后账号同步带回旧 theme=dark，仍保持浅色且不 PATCH', async () => {
    const mm = await mountLogin()
    themeButton('浅色').click()
    await mm.flush()

    expect(localStorage.getItem('panel-theme')).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')

    // 模拟登录成功：auth.loadMe() 会并发跑 syncDisplayPrefsFromServer()
    await mm.auth.loadMe()
    await mm.flush()

    expect(themeMode.value, '登录后不得被服务端旧 theme 覆盖回深色').toBe('light')
    expect(document.documentElement.dataset.theme, 'DOM 主题必须保持浅色').toBe('light')
    expect(localStorage.getItem('panel-theme')).toBe('light')
    expect(mm.fake.count(API.preferences.self(), 'PATCH'), '主题不回填服务端').toBe(0)
  })

  it('从未表态时默认跟随系统 system', () => {
    expect(THEME_OPTIONS.map((o) => o.value)).toContain('system')
    expect(themeMode.value).toBe('system')
  })
})
