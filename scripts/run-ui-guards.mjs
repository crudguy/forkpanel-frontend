#!/usr/bin/env node
// UI 守卫的唯一清单。
//
// 为什么要有这个文件：此前 `make check`（CI 实际跑的）串了 6 个脚本，
// `package.json` 的 `check:ui` 串了 8 个 ⇒ `check-hint-note` 与
// `check-load-binding` 从未在 CI 执行。两处各写一份清单，漏一个不会有任何提示。
//
// 新增守卫时**只改这里**：前端 `package.json` 的 `check:ui`，与后端 `make check`
// （经 `forkpanel-backend/ci/check-ui-guards.sh`）都转发到本文件。
//
// ⚠ 2026-11-05 实测发现上面这句话当时是**提前写下的**：Makefile 从来没有转发过，
//   当时 18 个守卫（含为修 F/P 级问题专门加的 check-nav-policy / check-bulk-scope /
//   check-component-imports）在 `make check` 里一次都没执行过——它们只在有人手动
//   跑 `npm run check:ui` 时生效。现已在后端补 `ci/check-ui-guards.sh` 并挂进
//   `make guards`（前端仓缺失时**判红**，不是跳过）。
//   「守卫存在」被当成「守卫在跑」是本项目反复出现的坑：改门禁时务必跑一次看输出，
//   不要只看文件在不在。
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

export const UI_GUARDS = [
  'check-sidenav.mjs',
  'check-page-head.mjs',
  'check-modal.mjs',
  'check-icon-names.mjs',
  'check-overlay-teleport.mjs',
  // 2026-11-17 弹层 ARIA：haspopup="menu" 却没有 role="menu" 的承诺与实现不符
  'check-popup-aria.mjs',
  'check-subtitles.mjs',
  'check-hint-note.mjs',
  // 2026-12-04 说明收起：常驻说明段落不得回潮；HintTip 门控必须认 slot（纯 slot 写法会整块不渲染）
  'check-hint-collapse.mjs',
  'check-load-binding.mjs',
  // 2026-12-15 复盘 P1②：能力已实装却谎称「即将推出 / 尚未接入」的过期文案守卫
  'check-no-stale-coming-soon.mjs',
  // 2026-12-15 复盘 P1④⑤：纯图标按钮 aria-label + 错误条 role=alert 可访问性基线
  'check-a11y-basics.mjs',
  // 2026-11-05 复盘新增：样式层此前完全无断言
  'check-css-vars.mjs',
  'check-raw-colors.mjs',
  'check-zindex.mjs',
  // 2026-11-05 A7 审计新增：批量作用域（筛选后"全选/已选/批量入参"必须同源于可见集合）
  'check-bulk-scope.mjs',
  // 2026-11-05 Q-09 新增：升级/重装/重启的等待逻辑必须走 serviceResume，判据形态不得降级
  'check-maintenance-wait.mjs',
  // 2026-12-11 任意来源升级后自动刷新：去重刷新 + 版本轮询 + 全局布局接线缺一不可
  'check-version-watch.mjs',
  // 2026-11-05 Q-09 新增：容器 6 个 Tab 的加载动作必须走 useRowLoad/useAsync
  'check-tab-load.mjs',
  // 2026-11-16 页签组织：.tab-pane 必须 display:contents（否则父级 gap 失效）、面板必须 v-show
  'check-tab-pane.mjs',
  // 2026-11-05 Q-09 新增：弹窗表单骨架只能有一份，变体集合钉住防止再复制
  'check-dialog-form.mjs',
  // 2026-11-05 P2 修复新增：模板里的 PascalCase 组件必须真绑定（漏 import 会静默渲染空元素）
  'check-component-imports.mjs',
  // 2026-11-05 F-05/F-09：侧栏/Tab/顶栏/命令面板/路由守卫必须共用同一份可达性判据
  'check-nav-policy.mjs',
  // 2026-11-05 Q-11：静默 catch 必须自证理由（吞掉根因的代价是「界面正常但功能全关」）
  'check-silent-catch.mjs',
  // 2026-11-06 F-21：单位标签 / 运行时长的单一事实源与两页接线（行为测试挡不住各写一份）
  'check-unit-format.mjs',
  // 2026-11-06 登录页主题：静态 HTML 默认值、color-scheme、自动填充兜底（删了构建全绿）
  'check-theme-scheme.mjs',
  // 2026-11-06 主题控制：三态接线与单一状态源（system 曾是 UI 到不了的假控制）
  'check-theme-control.mjs',
  // 2026-11-06 视觉系统 A→C→B：圆角收敛 / 分段控件统一 / 次级按钮中性化
  'check-visual-system.mjs',
  // 2026-11-11 WAF 状态呈现：纯函数单测挡不住视图里另写死一套，钉住接线与口径共用
  'check-waf-presentation.mjs',
  // 2026-11-11 WAF P2：停用态守恒 / 编辑弹窗入口 / 三条 apply 路径的草稿冲突检测
  'check-waf-p2.mjs',
  // 2026-11-11 WAF 表格几何：td 禁用 display:flex / 筛选条宽度覆盖 / 固定列总和上限
  'check-waf-layout.mjs',
  // 2026-11-19 表单控件宽高：.row 后代控件统一 38px；display:contents 内联组件的
  // label 须与 .row > label 同 flex 基值，否则 select/input 同行高低宽窄不一
  'check-form-control-size.mjs',
  // 2026-11-19 文件页工具行等高：align-items:center 只管中心，控件自身高度不齐
  // 仍会上下边参差；真机量得上传 38.4 / 帮助 34 / 显示隐藏 19.2，须钉死 38px 契约
  'check-files-toolbar-height.mjs',
  // 2026-11-20 防火墙表格列宽：百分比会让来源吸走全部余量、窄屏把动作列压到
  // 59.5px 截断；须按实测内容宽定固定列 px + 来源唯一弹性列
  'check-firewall-cols.mjs',
  // 2026-11-20 防火墙表单行动作列：下拉写死 128px 会在均分 254px 列里留下
  // 126px 空白（到端口框 136px vs 其它列间 10px）；须 width:100% + flex:none
  'check-firewall-form-row.mjs',
  // 2026-11-11 表格规范：每个含 <table> 的文件必须登记（接分页/排序 或 例外+理由），
  // 且不得再出现私有 .pager 样式——新加表格漏接是本类问题唯一的退化方式
  'check-table-convention.mjs',
  // 2026-11-12 行号编辑框：新增原生 textarea 必须登记，且侧栏/输入层共用行高、
  // 禁软折行、窗口化——单测挡不住有人把 white-space 改回 pre-wrap
  'check-line-numbers.mjs',
  // 2026-11-12 语法高亮：规则/配色单一事实源 + 每个编辑框调用点必须带文件类型信息
  'check-syntax-highlight.mjs',
  // 2026-11-13 B1 收尾：scoped 圆角野值（单值裸 px）回潮防护，含例外登记与扫描活性自检
  'check-radius-wildcard.mjs',
  // 2026-11-25 用户表「操作」列 sticky 右钉：编辑弹窗 Teleport 全屏遮罩会盖住
  // 列表中段让「编辑/删除」看不见（用户观感"用户会隐藏"）；须 sticky right:0 +
  // z-index ≥3（否则被 z-index:2 的吸顶表头压住），col 列宽不得带 position
  'check-users-acts-sticky.mjs',
  // 2026-11-16 曲线平滑：9 条数据曲线必须全部走统一平滑实现，禁止退回 polyline 直连
  'check-smooth-charts.mjs',
  // 2026-11-16 新建应用弹窗：分区声明 / 模板 section / 事件接线 / 错误映射必须一致
  'check-app-modal-nav.mjs',
  // 2026-11-13 全局兜底：main.ts 必须真挂 unhandledrejection / error（只写模块不算接线）
  'check-global-errors.mjs',
  // 2026-12-07 终端 CSP nonce：strict style-src 会拦 xterm 动态样式（没光标/没颜色），
  // 前后端 + 两个终端组件必须整条接通，缺一处功能就没了而 tsc/build/单测全绿
  'check-terminal-nonce.mjs',
  // 2026-12-07 公网访问「一次开启全自动」：脚本证书路径 ↔ panel-os::paths、certbot
  // deploy-hook、后端四步编排、前端五档/进度、两份 openapi 与 types 必须整条接通。
  // 任一处漂移都不会被 tsc/build/单测抓到（尤其路径漂移＝签发成功但仍自签）。
  'check-expose-acme.mjs',
  // 2026-12-07 跨仓路径：本地两仓并列、后端仓 CI 把前端仓检成子目录、前端仓 CI
  // 只检出自己——三种布局下后端仓位置都不同。写死兄弟目录会让后端仓 CI 直接
  // ENOENT，前端仓 CI 则退成 describe.skip 恒绿。钉住唯一探测模块与两端 CI 接线。
  'check-cross-repo-paths.mjs',
  // 2026-12-07 toast 离场：host 若用 width:max-content，离场元素 position:absolute
  // 一脱离流 host 就塌成 0，left/right:0 把提示压成 32px 竖条（文字逐字换行）。
  // 钉住「host 定宽 + 每条 fit-content 居中」；真实几何由 CDP 探针验证，非本守卫。
  'check-toast-leave-geometry.mjs',
  // 2026-12-08 二次提权全量拆除：后端已有全局 fail-closed 源码守卫，前端此前
  // 没有任何防线——重新加个按钮或把 10013 文案抄回来，tsc/build/单测全绿。
  // 钉住组件已删、端点/事件/错误码/会话字段/用户文案不得回潮。
  'check-no-elevation-ui.mjs',
  // 2026-12-18 页签吸顶布局：软件页签整页滚动须吸顶；定高列表页须取消 sticky
  // （top:58px 在定高页把 Tab 下推 58px 留空白块 + 审计页按钮错位）。两者构建/
  // 类型/DOM 测试全绿，只有真机几何看得见，故钉源码契约（含 bad-sample 自检）。
  'check-tab-sticky-layout.mjs',
  // 2026-12-19 复盘 F1：审计筛选参数曾是 Record<string, any>，字段名拼错 tsc 抓不到
  // ⇒ 筛选静默失效。生产代码禁裸 any 参数字典，基线钉 0（含哨兵与扫描活性自检）。
  'check-no-any-params.mjs',
  // 2026-12-19 概览卡片 id：后端 CARD_IDS 校验布局 PATCH、前端 overviewCards / CARD_LABEL
  // 各维护一份，任一端增删卡片另一端没跟上时 tsc/build/单测全绿（保存布局 400 / 新卡片进不了布局）。
  'check-dashboard-cards.mjs',
  // 2026-12-24 复盘 S-05/S-06：.ellipsis 绑了表格专用的 max-width:0 逼出 3 处绕过；
  // .muted 在安全页被改成另一种灰。样式问题 jsdom 抓不到，只能扫源码钉职责划分。
  'check-utility-classes.mjs',
]

let failed = 0
// 失败名单单独收集：CI 日志被截断时，只剩这一行也能定位是哪条守卫红了。
const failedNames = []
for (const name of UI_GUARDS) {
  console.log(`\n== ${name} ==`)
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', name)], { stdio: 'inherit' })
  if (r.status !== 0) {
    failed += 1
    failedNames.push(`${name}（exit ${r.status}）`)
    console.error(`✗ ${name} 未通过（exit ${r.status}）`)
  }
}

if (failed > 0) {
  console.error(`\n失败清单（${failed}/${UI_GUARDS.length}）：${failedNames.join('、')}`)
  console.error(`FAIL：${failed}/${UI_GUARDS.length} 个 UI 守卫未通过`)
  process.exit(1)
}
console.log(`\nPASS：${UI_GUARDS.length} 个 UI 守卫全部通过`)
