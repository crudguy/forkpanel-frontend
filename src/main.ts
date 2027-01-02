import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from '@/App.vue'
import { router } from '@/router'
import { api, API_VERSION } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import '@/styles/main.css'
import '@/styles/dialog-form.css'
import { applyTheme } from '@/composables/theme'
import { tableNav } from '@/composables/tableNav'
import { loginRedirect } from '@/composables/sessionRedirect'
import { GLOBAL_ERROR_TEXT, createGlobalErrorHandlers } from '@/composables/globalErrors'
import { toast } from '@/composables/useToast'

applyTheme()

const app = createApp(App)
app.use(createPinia())
app.use(router)
// C7：数据表键盘方向键行导航（roving tabindex）。给主数据 <table> 加 v-table-nav 即可。
app.directive('table-nav', tableNav)

/**
 * 全局错误提示收口。toast 模块在入口 chunk 里已经被路由与大量视图静态引用，
 * 这里再写 `import('@/composables/useToast')` 只会得到 Rollup 的
 * INEFFECTIVE_DYNAMIC_IMPORT 警告（拆不出独立 chunk），改成静态导入即可。
 *
 * ⚠ 兜底自己不能再抛：toast 内部若出问题，仍需留下 console 痕迹，不能让用户
 * 只看到页面无反应。因此保留 try/catch，而不是裸调 toast。
 */
function notifyGlobalError(text: string): void {
  try {
    toast(text, 'err')
  } catch (e) {
    console.error('[panel] 错误提示弹不出来：', e)
  }
}

/**
 * 最后一道兜底：错误边界（ErrorBoundary）拦不住的那些——watcher / 生命周期钩子 /
 * 异步 setup 里抛出的异常。只进 console 用户永远看不到，所以必须给可见反馈。
 *
 * ⚠ 文案与 globalErrors 同一句固定中文：`err.message` 常是英文内部串（TypeError 等），
 * 原样弹给用户既泄露实现细节，又会让同一类异常出现两种提示。细节只进 console。
 * ⚠ 与边界分工：边界捕获后返回 false 阻止冒泡，所以不会重复弹两次。
 */
app.config.errorHandler = (err, _instance, info) => {
  console.error(`[panel] 未捕获异常（${info}）：`, err)
  notifyGlobalError(GLOBAL_ERROR_TEXT)
}

// Vue 组件树之外的异常（动态 import 失败、async 事件处理器抛出的 rejection 等）
// 不会走 app.config.errorHandler。只进 console 的话用户看到的是「点了没反应」。
const globalErrors = createGlobalErrorHandlers({ notify: notifyGlobalError })
window.addEventListener('unhandledrejection', globalErrors.onUnhandledRejection)
window.addEventListener('error', globalErrors.onError)

// 全局事件：401 → 先清会话（丢弃残留的 me/权限，避免返回首页短暂渲染越权菜单）→ 跳登录
window.addEventListener('panel:unauthorized', () => {
  const auth = useAuthStore()
  auth.clearSession()
  // 会话过期后重新登录要回到刚才那页（含 query / hash），与 router.beforeEach 的
  // 深链回跳同口径；一律落概览会丢掉编辑态与过滤条件。
  router.push(loginRedirect(router.currentRoute.value.fullPath))
})
window.addEventListener('panel:csrf-expired', () => {
  window.location.reload()
})

// API 版本校验：前后端错配会产生难以定位的 bug，启动时显式检查
if (import.meta.env.PROD) {
  api.get<{ api: string }>(API.version())
    .then((v) => {
      if (v && v.api !== API_VERSION) {
        console.warn(`[panel] API 版本不匹配（后端 ${v.api} / 前端 ${API_VERSION}），请升级面板`)
      }
    })
    .catch(() => { /* 未登录时可忽略 */ })
}

app.mount('#app')
