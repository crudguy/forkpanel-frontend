import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { whyDisabledForPath, navGuardDecision } from '@/composables/navPolicy'
import { toast } from '@/composables/useToast'
import { withAssistantContext } from '@/composables/assistantContext'
import LoginView from '@/views/LoginView.vue'
import DashboardView from '@/views/DashboardView.vue'

// 除仪表盘外的模块均为懒加载：首屏只拉必要代码（首屏 gzip 硬线 110KB，见 ci/budgets.json）
export const router = createRouter({
  history: createWebHistory(),
  // 支持 #锚点 深链（如 /settings#caps：直达设置页的能力矩阵页签）；
  // 顺带修正"切换路由后仍停在旧滚动位置"的默认行为。
  scrollBehavior(to, from, savedPosition) {
    if (to.hash) return { el: to.hash, top: 24, behavior: 'smooth' }
    // 同一路径只变 query（任务详情 ?task=id、筛选等）不是换页：
    // router.replace 也会被当成导航，旧实现在这里把用户从列表下方滚回顶部。
    if (to.path === from.path) return savedPosition ?? false
    return savedPosition ?? { top: 0 }
  },
  routes: [
    { path: '/login', name: 'login', component: LoginView, meta: { title: '登录' } },
    {
      path: '/',
      component: () => import('@/layouts/MainLayout.vue'),
      meta: { requiresAuth: true },
      children: [
        { path: '', name: 'dashboard', component: DashboardView, meta: { title: '概览' } },
        {
          path: 'system',
          component: () => import('@/views/MonitorView.vue'),
          children: [
            { path: '', name: 'system', component: () => import('@/views/SystemView.vue'), meta: { title: '实时趋势' } },
            { path: 'pro', name: 'system-pro', component: () => import('@/views/ProfessionalView.vue'), meta: { title: '专业快照' } },
            { path: 'procs', name: 'system-procs', component: () => import('@/views/ProcessesView.vue'), meta: { title: '进程管理' } },
          ],
        },
        // 公网访问：独立顶层路由，不放进 /system 的 Tab 条（它属「安全」域，侧栏也归
        // 「安全」组）。旧链接 /system/expose 重定向至此；后端端点仍是
        // /api/v1/system/expose/*，与前端路由无关。
        { path: 'expose', name: 'system-expose', component: () => import('@/views/ExposeWizardView.vue'), meta: { title: '公网访问' } },
        { path: 'system/expose', redirect: '/expose' },
        // 「软件 / 服务」是同一页的两个 Tab，**由子路由承载**（两条路由指向同一组件）：
        // 顶栏标题随子路由 meta.title 变化、Tab 可深链可前进后退，与「主机监控」同范式。
        // 旧链接 /services 重定向到默认 Tab（软件）。
        { path: 'services', redirect: '/services/software' },
        { path: 'services/software', name: 'services-software', component: () => import('@/views/ServicesView.vue'), meta: { title: '软件' } },
        { path: 'services/units', name: 'services-units', component: () => import('@/views/ServicesView.vue'), meta: { title: '服务' } },
        // 服务详情：原先是列表页里的模态弹窗（启停+日志+配置三块挤在半屏里），
        // 改独立路由页后地址可分享、浏览器返回可用、编辑区有完整高度。
        // 不在侧边栏单列入口——由列表页行点击进入。
        { path: 'services/:unit', name: 'service-detail', component: () => import('@/views/ServiceDetailView.vue'), meta: { title: '服务详情' } },
        { path: 'sites', name: 'sites', component: () => import('@/views/SitesView.vue'), meta: { title: '网站' } },
        { path: 'apps', name: 'apps', component: () => import('@/views/AppsView.vue'), meta: { title: '应用' } },
        // WAF 是站点配置的一部分（同一次 apply 下发），单独开一页只为统一查看/批量调整
        { path: 'waf', name: 'waf', component: () => import('@/views/WafView.vue'), meta: { title: 'WAF' } },
        // 证书总览：与 WAF 同理——证书按 domain 归属站点，但需跨站统一巡检/续期/装根 CA，
        // 故单列一项做全局视角（申请/续期/删除的快捷入口仍保留在「编辑站点」弹窗内）。
        { path: 'certs', name: 'certs', component: () => import('@/views/CertsView.vue'), meta: { title: '证书' } },
        { path: 'files', name: 'files', component: () => import('@/views/FilesView.vue'), meta: { title: '文件' } },
        { path: 'databases', name: 'databases', component: () => import('@/views/DatabasesView.vue'), meta: { title: '数据库' } },
        { path: 'containers', name: 'containers', component: () => import('@/views/ContainersView.vue'), meta: { title: '容器' } },
        { path: 'backups', name: 'backups', component: () => import('@/views/BackupsView.vue'), meta: { title: '备份' } },
        {
          path: 'firewall',
          component: () => import('@/views/SecurityCenterView.vue'),
          children: [
            { path: '', name: 'firewall', component: () => import('@/views/FirewallView.vue'), meta: { title: '防火墙规则' } },
            { path: 'baseline', name: 'firewall-baseline', component: () => import('@/views/SecurityView.vue'), meta: { title: '安全基线' } },
          ],
        },
        {
          path: 'cron',
          component: () => import('@/views/TaskCenterView.vue'),
          children: [
            { path: '', name: 'cron', component: () => import('@/views/CronView.vue'), meta: { title: '计划任务' } },
            { path: 'tasks', name: 'cron-tasks', component: () => import('@/views/TasksView.vue'), meta: { title: '任务中心' } },
          ],
        },
        {
          path: 'logs',
          component: () => import('@/views/LogCenterView.vue'),
          children: [
            // 统一日志入口：系统/应用/网站三类原始日志共用 LogsView（只按 scope 过滤来源），
            // WAF / SSH 是结构化事件表，各用专用视图；模块自身的日志弹窗/页签保持不动。
            { path: '', name: 'logs', component: () => import('@/views/LogsView.vue'), props: { scope: 'system' }, meta: { title: '系统日志' } },
            { path: 'apps', name: 'logs-apps', component: () => import('@/views/LogsView.vue'), props: { scope: 'apps' }, meta: { title: '应用日志' } },
            { path: 'sites', name: 'logs-sites', component: () => import('@/views/LogsView.vue'), props: { scope: 'sites' }, meta: { title: '网站日志' } },
            { path: 'waf', name: 'logs-waf', component: () => import('@/views/WafLogsView.vue'), meta: { title: 'WAF 日志' } },
            { path: 'ssh', name: 'logs-ssh', component: () => import('@/views/SshLogsView.vue'), meta: { title: 'SSH 登录' } },
            { path: 'audit', name: 'logs-audit', component: () => import('@/views/AuditView.vue'), meta: { title: '审计日志' } },
          ],
        },
        { path: 'notifications', name: 'notifications', component: () => import('@/views/NotificationsView.vue'), meta: { title: '通知' } },
        { path: 'terminal', name: 'terminal', component: () => import('@/views/TerminalView.vue'), meta: { title: '终端' } },
        { path: 'assistant', name: 'assistant', component: () => import('@/views/AssistantView.vue'), meta: { title: 'AI 助手' } },
        // 「目录与位置」2026-11-19 从 /system 的 Tab 提升为系统域一级页：
        // 它是部署事实（面板/数据/日志/Web 服务器落点），不是监控指标；同时
        // 让帮助页「常用操作」可引用（那张表只认 NAV_ITEMS，不认非导航子路由）。
        // 旧 /system/dirs 重定向兜住已有书签与 deep link。
        { path: 'dirs', name: 'dirs', component: () => import('@/views/DirectoriesView.vue'), meta: { title: '目录与位置' } },
        { path: 'system/dirs', redirect: '/dirs' },
        { path: 'settings', name: 'settings', component: () => import('@/views/SettingsView.vue'), meta: { title: '设置' } },
        { path: 'help', name: 'help', component: () => import('@/views/HelpView.vue'), meta: { title: '帮助' } },
        { path: 'processes', redirect: '/system/procs' },
        { path: 'professional', redirect: '/system/pro' },
        { path: 'security', redirect: '/firewall/baseline' },
        { path: 'tasks', redirect: '/cron/tasks' },
        { path: 'users', name: 'users', component: () => import('@/views/UsersView.vue'), meta: { title: '用户' } },
        { path: 'audit', redirect: '/logs/audit' },
        // 兜底：未知路径渲染 404 页（**不再重定向到首页**）。
        // 放在布局 children 里 ⇒ 侧栏保留，用户能直接切去别处；
        // 原来的 redirect 会让"旧书签/拼错地址"看起来像"面板把我踢回首页"。
        {
          path: ':pathMatch(.*)*',
          name: 'not-found',
          component: () => import('@/views/NotFoundView.vue'),
          meta: { title: '页面不存在' },
        },
      ],
    },
  ],
})

// 页面标题统一格式：`<页面> - 叉叉面板 - ForkPanel`（见 index.html 兜底文案）。
const APP_TITLE = '叉叉面板 - ForkPanel'
router.afterEach((to) => {
  const page = typeof to.meta.title === 'string' ? to.meta.title : ''
  document.title = page ? `${page} - ${APP_TITLE}` : APP_TITLE
})

router.beforeEach(async (to, from) => {
  if (!to.meta.requiresAuth) return true
  const auth = useAuthStore()
  if (!auth.loggedIn) {
    // 带 redirect：登录后回到原本要去的页面（深链 / 会话过期不再一律落概览）
    try { await auth.loadMe() } catch { return { name: 'login', query: { redirect: to.fullPath } } }
    if (!auth.loggedIn) return { name: 'login', query: { redirect: to.fullPath } }
  }
  // F-09：深链进来的页面也过同一套 cap+perm 判据。
  // 决策本身是纯函数（navGuardDecision），这里只负责取状态 + 给可见反馈。
  const why = whyDisabledForPath(auth, to.path)
  const decision = navGuardDecision({
    capsLoaded: Object.keys(auth.capabilities).length > 0,
    toName: typeof to.name === 'string' ? to.name : undefined,
    why,
  })
  if (decision !== true) {
    toast(`无法打开该页面：${why}`, 'err')
    return decision
  }
  // 侧栏成为 /assistant 唯一入口后，「解释上一页」改由路由层自动续上：
  // 从任意页进来都带 ?ctx=来源页标题。纯函数已挡住「已带 ctx」，
  // 重定向重跑本守卫时不会无限循环。
  return withAssistantContext(to, from) ?? true
})
