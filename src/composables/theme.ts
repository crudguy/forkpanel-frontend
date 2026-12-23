/**
 * 主题：暗 / 亮 / 跟随系统（浏览器级偏好，不跟账号走）。
 * 写 localStorage('panel-theme')，并同步到 <html data-theme>。
 *
 * 与 useTablePrefs 同款范式：模块级单例 ref + 选项常量 + 白名单校验。
 * 用户菜单、登录页两处都读同一份选中态；各持一份 ref 就会出现
 * 「A 处切了、B 处还显示旧选中态」，而 DOM 主题其实已经是新的。
 *
 * 为什么是浏览器级而非账号级（2026-12-23 裁决，推翻 045 的 theme 入 user_preferences）：
 * 颜色模式本质是「这台设备/这个浏览器此刻的外观」，天然与 prefers-color-scheme
 * 同源；跟账号走会和登录页的三态入口打架——未认证态选的主题写在本机，登录后
 * 账号级同步又把服务端旧值覆盖回来，用户感觉「选了没生效」。因此这里只写本机、
 * 不触发显示偏好 PATCH；其余 4 项显示偏好（密度/列显隐/每页条数/侧栏折叠）
 * 仍由 useDisplayPrefs 做账号级同步。默认 'system' 让新用户真正跟随系统外观。
 *
 * 入口只保留「直接选一档」这一种形态：顶栏那个「循环到下一档」的快捷钮已删
 * （2026-11-17）——三态循环等于盲切，用户无法指定目标档，与菜单里的同一偏好重复。
 */
import { ref } from 'vue'

export type ThemeMode = 'dark' | 'light' | 'system'

const KEY = 'panel-theme'
const VALID: ThemeMode[] = ['dark', 'light', 'system']

/** 三态选项：label / hint / icon 是 UI 的唯一事实源（守卫钉住不得删掉 system）。 */
export const THEME_OPTIONS: { value: ThemeMode; label: string; hint: string; icon: string }[] = [
  { value: 'dark', label: '深色', hint: '始终使用深色界面', icon: 'moon' },
  { value: 'light', label: '浅色', hint: '始终使用浅色界面', icon: 'sun' },
  { value: 'system', label: '跟随系统', hint: '随操作系统外观自动切换', icon: 'monitor' },
]

/** localStorage 是用户可改的：非法值不能变成无人匹配的 data-theme 脏值。 */
export function isThemeMode(v: unknown): v is ThemeMode {
  return typeof v === 'string' && (VALID as string[]).includes(v)
}

/** 从未表态或脏值一律默认跟随系统（与静态首屏的 @media 浅色规则同向，不闪）。 */
export function getTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY)
    return isThemeMode(v) ? v : 'system'
  } catch {
    return 'system' // 隐私模式 / 存储被禁：回落默认，不让启动崩
  }
}

/** 模块级单例：两处 UI 共享；切主题只经 setTheme 写入。 */
export const themeMode = ref<ThemeMode>(getTheme())

/** 本机是否显式选过主题？null = 从未表态（localStorage 没有合法值）。 */
export function storedTheme(): ThemeMode | null {
  try {
    const v = localStorage.getItem(KEY)
    return isThemeMode(v) ? v : null
  } catch {
    return null
  }
}

/** jsdom / 老浏览器没有 matchMedia：缺它时按暗色解析，不让启动崩。 */
function systemQuery(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: light)')
    : null
}

export function applyTheme() {
  const t = themeMode.value
  const sys = systemQuery()?.matches ? 'light' : 'dark'
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = t === 'system' ? sys : t
}

/** 写本机（含 localStorage + <html data-theme>）；不触发任何服务端请求。 */
export function applyThemeMode(mode: ThemeMode) {
  if (!isThemeMode(mode)) return
  themeMode.value = mode
  try {
    localStorage.setItem(KEY, mode)
  } catch {
    /* 隐私模式 / 配额满：写不进去时本次会话仍生效（已 apply），不打扰用户 */
  }
  applyTheme()
}

/** 用户操作：只写本机，不通知服务端（主题是浏览器级偏好）。非法值不产生写入。 */
export function setTheme(mode: ThemeMode) {
  if (!isThemeMode(mode)) return
  applyThemeMode(mode)
}

if (typeof window !== 'undefined') {
  systemQuery()?.addEventListener('change', () => {
    if (themeMode.value === 'system') applyTheme()
  })
  // 多标签页：另一页改了偏好，本页的选中态与 data-theme 都要跟上
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return
    const v: unknown = e.newValue
    themeMode.value = isThemeMode(v) ? v : 'system'
    applyTheme()
  })
}
