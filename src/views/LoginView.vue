<script setup lang="ts">
/**
 * 登录页 + 首启向导。
 *
 * 刻意不做的事：
 * - 不用 GET 提交口令（口令不得进 URL / 访问日志 / Referer）
 * - 不在前端做任何"记住用户名"（减少信息泄露面）
 * - 不做常驻注册：首启向导只在后端数据库无 owner 且引导令牌有效时可用，
 *   令牌由 `panel serve` 首启打印到服务器终端（一次性、30 分钟）。
 */
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import { generateStrongPassword, passwordPolicyOk } from '@/utils/password'
import { themeMode, setTheme, THEME_OPTIONS } from '@/composables/theme'
import { withNonce } from '@/composables/terminalTheme'

const auth = useAuthStore()
const router = useRouter()
const route = useRoute()

// checking：status 查询中；bootstrap：首启向导；done：建号成功待登录
const mode = ref<'checking' | 'login' | 'bootstrap' | 'done'>('checking')
const tokenActive = ref(false)

onMounted(async () => {
  try {
    const s = await api.get<{ needs_bootstrap: boolean; token_active: boolean }>(API.auth.status())
    if (s.needs_bootstrap) {
      mode.value = 'bootstrap'
      tokenActive.value = s.token_active
      return
    }
  } catch { /* status 不可用时降级为登录表单，提交时后端会给出明确错误 */ }
  mode.value = 'login'
})

// ── 登录表单 ──
const username = ref('')
const password = ref('')
const totp = ref('')
const needTotp = ref(false)
const error = ref('')
const busy = ref(false)

/** 登录后回跳：只接受站内绝对路径，拒绝 //evil.com 与 http(s):// 外链 */
function safeRedirect(v: unknown): string {
  const s = typeof v === 'string' ? v : ''
  return s.startsWith('/') && !s.startsWith('//') ? s : '/'
}

async function submit() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await auth.login(username.value, password.value, needTotp.value ? totp.value : undefined)
    await router.replace(safeRedirect(route.query.redirect))
  } catch (e) {
    const code = (e as { code?: number }).code
    if (code === 10010) {
      // 后端在开启 MFA 时返回特定码，此处引导输入动态口令
      needTotp.value = true
      error.value = '该账户已启用两步验证，请输入动态口令'
    } else if (code === 10002) {
      // 后端对"用户名不存在 / 口令错 / 动态口令错"一律返回 401 + 10002（防用户名
      // 枚举），而通用 errorText 把 10002 翻成"登录已过期，请重新登录"——在登录页
      // 上这话是错的：人已经站在登录页，"重新登录"只会让他反复输同一个错口令。
      // 此处按上下文改说凭据问题，并区分是否已在输动态口令。
      error.value = needTotp.value
        ? '动态口令不正确，或恢复码已被使用'
        : '用户名或口令不正确（用户名不存在与口令错误不会区分）'
    } else {
      error.value = errorText(e)
    }
  } finally {
    busy.value = false
  }
}

// ── 首启向导 ──
const bToken = ref('')
const bUsername = ref('')
const bPassword = ref('')
const bPassword2 = ref('')
const bError = ref('')
/** 首启表单字段级错误：就近显示在对应输入框下；bError 只留给服务端错误。 */
const bFieldErrors = ref<Partial<Record<'password' | 'confirm', string>>>({})
const bBusy = ref(false)
const reveal = ref(false)        // 口令明文/掩码切换（含生成后的可见性）
const copied = ref(false)        // 「已复制」瞬时反馈

// 与后端 check_password_policy 同规则的本地镜像（≥10 位 + ≥2 字符类）
const policyOk = computed(() => passwordPolicyOk(bPassword.value))

// 小白一键生成强口令：填充两框并立即明文展示，避免手抄随机串出错
function genPassword() {
  const p = generateStrongPassword()
  bPassword.value = p
  bPassword2.value = p
  reveal.value = true
}

// 复制到剪贴板（优先异步 Clipboard API，退化到 execCommand 兜底）
async function copyPassword() {
  if (!bPassword.value) return
  try {
    await navigator.clipboard.writeText(bPassword.value)
  } catch {
    const ta = document.createElement('textarea')
    ta.value = bPassword.value
    // CSP：属性式 `ta.style.X = Y` 被 `style-src 'self'` 拒；改 setAttribute 挂 nonce。
    withNonce(ta).setAttribute('style', 'position: fixed; opacity: 0; pointer-events: none;')
    document.body.appendChild(ta)
    ta.select()
    try { document.execCommand('copy') } catch { /* 剪贴板不可用，忽略 */ }
    document.body.removeChild(ta)
  }
  copied.value = true
  window.setTimeout(() => { copied.value = false }, 1500)
}

// 首启「从文件读取令牌」：浏览器经 localhost 端点取服务器磁盘上的明文令牌，
// 免手抄终端输出。仅 localhost 可取（远程 / 反代在 non-loopback 终结 → 403）；
// 面板已初始化（owner 已存在 / 令牌已用 / 过期）→ 404。
//
// 公网 IP 直连首启（安装默认形态）下，这个按钮必然 403：码只能从安装输出 /
// 服务器终端拿。故非回环访问时干脆不显示按钮，直接告诉用户去哪儿抄码，
// 免得点出一个红色错误让人以为安装坏了。
const onLoopback = computed(() => {
  const h = window.location.hostname
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]'
})
const readTokenError = ref('')
async function readTokenFromFile() {
  if (bBusy.value) return
  readTokenError.value = ''
  try {
    const d = await api.get<{ token: string }>(API.auth.bootstrapToken(), { skipAuthRedirect: true })
    if (d?.token) {
      bToken.value = d.token
      bError.value = ''        // 取到令牌清掉可能的「令牌过期」提示
    } else {
      readTokenError.value = '未能取到令牌，请在服务器本地访问面板'
    }
  } catch (e) {
    const code = (e as { code?: number }).code
    if (code === 10003) {
      readTokenError.value = '该操作仅限本机（localhost）访问：请在服务器本地或经 SSH 隧道（ssh -L）访问面板'
    } else if (code === 10004) {
      readTokenError.value = '面板已完成初始化或令牌不可用，请直接登录'
      mode.value = 'login'
    } else {
      readTokenError.value = errorText(e)
    }
  }
}

async function submitBootstrap() {
  if (bBusy.value) return
  bError.value = ''; bFieldErrors.value = {}
  if (!policyOk.value) { bFieldErrors.value.password = '密码需至少 10 位，且包含至少两类字符'; return }
  if (bPassword.value !== bPassword2.value) { bFieldErrors.value.confirm = '两次输入的密码不一致'; return }
  bBusy.value = true
  try {
    // skipAuthRedirect：令牌错误返回 401 时不触发全局"跳登录"事件
    await api.post(API.auth.bootstrap(), {
      token: bToken.value.trim(),
      username: bUsername.value.trim(),
      password: bPassword.value,
    }, { skipAuthRedirect: true })
    mode.value = 'done'
  } catch (e) {
    const code = (e as { code?: number }).code
    if (code === 10005) {
      bError.value = '该面板已完成初始化，请直接登录'
    } else if (code === 10011) {
      bError.value = '初始化码不正确或已过期（30 分钟有效，用后即焚）。请在安装输出或服务器终端重新获取'
    } else {
      bError.value = errorText(e)
    }
  } finally {
    bBusy.value = false
  }
}
</script>

<template>
  <div class="login">
    <!-- 品牌 LOGO（橙红渐变方块 + 狗头，与侧边栏品牌一致），所有模式共用 -->
    <div class="brand-logo"><Icon name="dog" :size="34" /></div>

    <!-- 首启：检测中 -->
    <form v-if="mode === 'checking'" class="card" @submit.prevent>
      <h1>叉叉面板 ForkPanel</h1>
    </form>

    <!-- 首启：创建 owner -->
    <form v-else-if="mode === 'bootstrap'" class="card" @submit.prevent="submitBootstrap">
      <h1>初始化面板</h1>

      <p v-if="!tokenActive" class="warn" role="alert">
        初始化码不存在或已过期：在服务器上重启面板服务（<code>sudo systemctl restart panel</code>）可重新生成
      </p>

      <label>
        <span>初始化码</span>
        <div class="pw-field">
          <input v-model="bToken" autocomplete="off" spellcheck="false" required :disabled="bBusy" placeholder="32 位十六进制" />
          <button v-if="onLoopback" type="button" class="pw-toggle" :disabled="bBusy" @click="readTokenFromFile">从文件读取</button>
        </div>
        <span v-if="!onLoopback" class="hint">
          初始化码在安装输出或服务器终端显示（30 分钟有效，创建 owner 后立即失效）
        </span>
      </label>
      <p v-if="readTokenError" class="error" role="alert">{{ readTokenError }}</p>

      <label>
        <span>管理员用户名</span>
        <input v-model="bUsername" autocomplete="username" required :disabled="bBusy" placeholder="默认 admin" />
      </label>

      <label>
        <span>密码</span>
        <div class="pw-field">
          <input v-model="bPassword" :type="reveal ? 'text' : 'password'" autocomplete="new-password" required :disabled="bBusy" />
          <button type="button" class="pw-toggle" :disabled="bBusy" @click="reveal = !reveal">{{ reveal ? '隐藏' : '显示' }}</button>
        </div>
        <span v-if="bFieldErrors.password" class="field-err" role="alert">{{ bFieldErrors.password }}</span>
      </label>
      <div class="pw-actions">
        <button type="button" class="btn-ghost btn-sm" :disabled="bBusy" @click="genPassword">生成强口令</button>
        <button type="button" class="btn-ghost btn-sm" :disabled="bBusy || !bPassword" @click="copyPassword">{{ copied ? '已复制' : '复制' }}</button>
      </div>
      <p class="hint" :class="{ ok: policyOk }">{{ policyOk ? '密码强度达标' : '至少 10 位，且包含字母 / 数字 / 符号中的两类' }}</p>

      <label>
        <span>确认密码</span>
        <input v-model="bPassword2" :type="reveal ? 'text' : 'password'" autocomplete="new-password" required :disabled="bBusy" />
        <span v-if="bFieldErrors.confirm" class="field-err" role="alert">{{ bFieldErrors.confirm }}</span>
      </label>

      <!-- 服务端 / 归属不到输入框的错误走整段条；字段校验见各输入框下方。 -->
      <p v-if="bError" class="error" role="alert">{{ bError }}</p>

      <button type="submit" class="btn-primary" :disabled="bBusy">
        {{ bBusy ? '创建中…' : '创建管理员账号' }}
      </button>
    </form>

    <!-- 首启：成功 -->
    <form v-else-if="mode === 'done'" class="card" @submit.prevent>
      <h1>初始化完成</h1>
      <button type="submit" class="btn-primary" @click="mode = 'login'">去登录</button>
    </form>

    <!-- 常规登录 -->
    <form v-else class="card" @submit.prevent="submit">
      <h1>叉叉面板 ForkPanel</h1>

      <label>
        <span>用户名</span>
        <input v-model="username" autocomplete="username" required :disabled="busy" />
      </label>

      <label>
        <span>密码<HintTip wide label="忘记口令说明">
          <p>忘记口令？在服务器执行 <code>panel passwd &lt;用户名&gt;</code></p>
        </HintTip></span>
        <input v-model="password" type="password" autocomplete="current-password" required :disabled="busy" />
      </label>

      <label v-if="needTotp">
        <span>动态口令</span>
        <input v-model="totp" inputmode="numeric" autocomplete="one-time-code" placeholder="6 位数字" />
      </label>

      <p v-if="error" class="error" role="alert">{{ error }}</p>

      <button type="submit" class="btn-primary" :disabled="busy">
        {{ busy ? '登录中…' : '登录' }}
      </button>
    </form>

    <!-- 登录页没有顶栏/用户菜单，这里给独立三态入口。必须留在 .login 根层、
         所有 v-if 表单之外，否则只有某一种 mode 才看得到。与用户菜单共用
         THEME_OPTIONS + setTheme + themeMode，选中态同源。 -->
    <div class="theme-seg" role="group" aria-label="界面主题">
      <button v-for="o in THEME_OPTIONS" :key="o.value" type="button"
        :class="{ on: themeMode === o.value }" :title="o.hint"
        :aria-pressed="themeMode === o.value" @click="setTheme(o.value)">
        <Icon :name="o.icon" :size="14" /> {{ o.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.login { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 20px; min-height: 100vh; padding: 24px; }
.brand-logo {
  width: 64px; height: 64px; border-radius: var(--radius-lg);
  display: grid; place-items: center;
  background: var(--gradient); box-shadow: var(--glow);
}
.card { width: 100%; max-width: 360px; display: flex; flex-direction: column; gap: 14px; }
h1 { font-size: var(--fs-20); margin: 0; text-align: center; }
label { display: flex; flex-direction: column; gap: 6px; font-size: var(--fs-13); }
.error { color: var(--c-danger); font-size: var(--fs-13); margin: 0; }
.warn {
  color: var(--c-warn); background: var(--c-warn-bg);
  border-radius: var(--radius-xs); padding: 10px 12px; font-size: var(--fs-13); margin: 0;
}
.warn code { font-size: var(--fs-12); }
.hint { color: var(--c-text-dim); font-size: var(--fs-12); margin: -6px 0 0; }
.hint.ok { color: var(--c-ok); }
.pw-field { display: flex; gap: 8px; align-items: stretch; }
.pw-field input { flex: 1; min-width: 0; }
.pw-toggle {
  flex: none; padding: 0 12px; font-size: var(--fs-13);
  border-radius: var(--radius-xs); border: 1px solid var(--c-border);
  background: transparent; color: var(--c-text-dim); cursor: pointer;
}
.pw-toggle:hover:not(:disabled) { color: var(--c-text); }
.pw-actions { display: flex; gap: 8px; margin: -2px 0 2px; }
/* 主题三态：选中项浅底 + 品牌色文字 + 加粗，与全站分段控件同源（见
   check-visual-system.mjs 的 C 阶段）。此前用 ::before 滑动拨块表达选中态，
   激活按钮自身却没有 --seg-on-bg，7 个消费文件里只有这一份不同规范。
   ⚠ 三格等宽仍必须用 grid 1fr 显式均分 + 容器给定宽度：flex:1 (basis 0) 下
   fit-content 容器会收缩到各项 min-content 之和，「跟随系统」被压到比文字窄
   而换行（已实测踩坑）。等宽前提是容器宽 ≥ 3×最宽项（360/3=120 > 91，安全）。 */
.theme-seg {
  display: grid; grid-template-columns: repeat(3, 1fr);
  width: 100%; max-width: 360px;
  padding: 3px; border: 1px solid var(--seg-border); border-radius: var(--seg-radius);
  background: var(--seg-bg);
}
.theme-seg button {
  min-width: 0; white-space: nowrap;
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  padding: 5px 0; border: none; border-radius: var(--seg-item-radius);
  background: transparent; color: var(--seg-fg);
  font-size: var(--fs-12); cursor: pointer;
}
.theme-seg button:hover:not(.on) { color: var(--c-text); }
.theme-seg button.on { background: var(--seg-on-bg); color: var(--seg-on-fg); font-weight: 600; }
</style>
