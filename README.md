# ForkPanel（叉叉面板）· 轻量 Linux 服务器管理面板 · 前端

**技术栈**：Vue 3.5（`<script setup>`）+ TypeScript 6 + Vite 8 + Pinia 4 + vue-router 5；
测试用 Vitest 5（默认 node 环境，组件用例按需 `// @vitest-environment jsdom`）
**形态**：构建期产出 `dist/`（带内容哈希），由后端（`forkpanel-backend`）编译期内嵌进单文件
二进制，运行期零 Node 依赖。

> **分发与安装不在本仓库**：面板以单文件二进制分发（已内嵌本仓库 `dist/`），安装 / 升级由
> 后端仓库的 [`get-panel.sh`](https://github.com/crudguy/forkpanel-backend/blob/main/deploy/get-panel.sh)
> 一键完成；安装器支持下载进度（ETA）与断点续传。完整说明见后端
> [`README.md`](https://github.com/crudguy/forkpanel-backend) 与
> [`docs/distribution.md`](https://github.com/crudguy/forkpanel-backend/blob/main/docs/distribution.md)。

> **换仓库 / 自建分发**：本仓 CI 按固定路径检出后端仓（`crudguy/forkpanel-backend`）的
> **main**，只用于跨仓源码守卫；`scripts/check-cross-repo-paths.mjs` 会断言这条配置。
> 反向的版本约束是**单向 pin**：后端 CI / Release 按 `ci/frontend-pin.txt` 检出本仓的
> 配套提交。迁移到新 GitHub 路径时，本仓需改 `.github/workflows/ci.yml`、上述守卫断言与
> README 链接；**完整清单与发版顺序见后端 [`README.md` 的「换仓库 / 自建分发」一节](https://github.com/crudguy/forkpanel-backend#换仓库--自建分发迁移到新-github-组织或-fork)**。

---

## 本仓库职责（与后端彻底分离）

| 关注点 | 归属 |
|---|---|
| 界面与交互、能力矩阵驱动的菜单/按钮、SSE 消费、表单前置校验、WAF 页面编排 | **本仓库（前端）** |
| 业务逻辑、数据持久化、鉴权/RBAC/CSRF、OS 能力探测、WAF 规则渲染与下发 | forkpanel-backend（后端） |

> **通信边界**：本仓库**只**通过 `https://<host>/api/v1/*`（REST + SSE + 终端 WebSocket）
> 与后端通信，不持有任何后端实现代码。两端唯一的“接口契约”是后端产出的
> [`src/api/openapi.yaml`](src/api/openapi.yaml)（OpenAPI 3.1，后端事实源的逐字节副本）。

## 产品定位与未实施范围

定位是**单机低配 VPS 的轻量运维面板**：单文件静态二进制 + 内嵌前端，前后端经 OpenAPI
契约分离；`panel serve` 单实例 + 本地 SQLite 是主动取舍。下表能力**当前未实施**；
后端仓 `docs/design-*.md` 只记录取舍，不代表可用功能：

| 范围 | 状态 | 原因 / 说明 |
|---|---|---|
| 多节点纳管 / 集中运维 | 定位外，不做 | 单实例是主动取舍；`design-multi-node.md` 标注「设计稿（未实施）」，没有 `/api/v1/cluster/*` 路由 |
| 多租户虚拟主机 / 邮件 / FTP | 定位外，不做 | 与「单机运维面板」定位不符，不进补齐队列 |
| 插件 / 扩展生态 | 定位外，不做 | 动态加载会破坏「单文件 + 内嵌前端」优势；`design-plugin-system.md` 同为未实施设计稿 |
| 完全无状态化 / 空闲按需启动 / 原生 PAM 权限 | 张力争议，不做 | 持久化任务、会话与审计依赖本地状态；只借理念，不照搬形态 |
| i18n 多语言 | 排期，未实施 | 属产品广度，不影响生产可用性；界面文案当前仅中文，能力位不伪装支持 |
| GPU / SMART 监控、FTS5 全文检索 | 排期，未实施 | 同上；能力位与契约不会伪装成已支持 |

> 历史审计文档中的「open 项 / 设计稿」可能仍描述上述能力；**以本表与当前代码为准**。

## 关键纪律（有门禁的会标出）

1. **统一 HTTP 客户端**：所有请求走 `src/api/client.ts`（自动附加 `X-CSRF-Token`、统一超时 /
   幂等重试、401 / CSRF 失效 / 错误码映射）。禁止绕过 client 直接 `fetch`——
   `ci/check-contract.sh` 的 [B] 项会判红。
2. **接口路径单一来源**：组件不硬编码 `/api/v1/*`，一律从 `src/api/endpoints.ts` 取；
   静态路径必须已在契约声明（同一门禁 [A] 项）。带参数端点用模板字符串并
   `encodeURIComponent`。
3. **能力矩阵驱动 UI**：能力位 `supported=false` 时菜单/按钮置灰并显示原因，不渲染 0 或假数据。
   可见性与可进入性判据集中在 `composables/navPolicy.ts`，由 `check-nav-policy.mjs` /
   `check-sidenav.mjs` 钉住接线。
4. **平台差异只读后端能力位**：不写 `if (isLinux)` / `navigator.platform` / 构建期平台分支；
   平台与上限信息来自 `GET /api/v1/system/capabilities`（`platform` / `limits`），
   能力位来自 `/auth/me` 与同一接口。
5. **后端 / 用户内容不进 `v-html`**：一律文本插值，杜绝 XSS。唯一例外是 `Icon.vue` 渲染
   **内置 SVG 常量**（不来自后端或用户输入）。
6. **契约类型自动生成**：`src/api/gen/types.ts` 由 `openapi-typescript` 生成，禁止手改；
   手写的 `src/api/types.ts` 只保留运行时语义（`CAP` / `CapabilityMap` / 错误码分段等）。

## WAF 页面（前端编排）

WAF 是站点配置的一部分（与站点同一次 `POST /sites/apply` 下发），单独成页只为跨站统一
查看与批量调整。规则集是后端的**自研固定规则**（未接 ModSecurity / CRS，也不支持自定义
正则），前端只负责档位、数值、名单与模板的编排。页面三个页签（`v-show` 保状态，切回不丢
未应用的草稿）：

- **站点防护**：逐站编辑档位（基础 / 严格）、CC 限速、突发桶、并发连接数、IP 白 / 黑名单；
  「路径限速」「空闲超时」「方法白名单」是格下小按钮弹窗，结果先落本地草稿，点「应用」才
  下发。观察模式只读展示徽标，开关在「网站 → 编辑站点」的 WAF 段。
- **策略模板**：模板 CRUD（名称、档位、限速、突发、连接数、路径限速、空闲超时、方法白名单、
  IP 名单），可勾选多个站点批量套用。套用前逐站比对现值（防覆盖他人刚保存的配置），套用后
  站点被开启防护；模板删除不影响已套用站点。
- **日志与告警**：拦截事件按站点 / 状态码 / 时间筛选，支持分页与「全部」（分批拉取）；
  告警是单例配置（开关、阈值、窗口分钟）。

关键交互约定（均有单测 / 守卫）：

- **应用前重拉站点现值**：单站、批量、模板套用三条路径都先 `assertFresh`，避免用旧快照
  覆盖别处刚保存的配置。
- **失败即停**：批量下发遇到第一个失败就停，不把后续站点刷成同样的错。
- **停用站点可保存规格但不下发**，界面如实计数并提示。
- **Caddy 站点**：IP 名单双端都实装；限速 / 突发 / 并发连接 / 路径限速 / 空闲超时在标准
  Caddy 官方构建下不支持（无 `rate_limit` 等指令），前端置灰并说明原因；含这些项的模板
  套用会被后端拒绝或忽略。
- **模板 PATCH 是全量替换**：表单每次提交全部字段，不能靠“省略 = 保留”的 PATCH 语义。

纯逻辑集中在 `composables/siteWaf.ts`（草稿 / 脏检查 / apply 体）、`useWafTemplates.ts`、
`useWafEvents.ts`、`useWafAlert.ts`、`useWafUriRules.ts`、`wafPresentation.ts`、
`wafTemplateModel.ts`；呈现接线由 `check-waf-presentation.mjs` / `check-waf-p2.mjs` /
`check-waf-layout.mjs` 守卫。

## 目录

### 必需目录与文件（随仓版本控制）

| 路径 | 用途 |
|---|---|
| `index.html` · `vite.config.ts` · `vitest.config.ts` · `tsconfig.json` | Vite 入口 / 构建配置（含构建期剥 HTML 注释）/ 测试配置 / TS 配置 |
| `package.json` · `pnpm-lock.yaml` · `pnpm-workspace.yaml` | 依赖与脚本 / 锁文件 / pnpm 12.29.0 workspace 与安全 overrides（minimatch / source-map-js / parse5） |
| `Makefile` | 门禁单一事实源：`check: test contract check-gen-types build ui size`；另有 `audit` / `coverage` / `typecheck` |
| `src/` | 全部源码（下表） |
| `scripts/` | **51 个** UI 守卫，由 `run-ui-guards.mjs` 的 `UI_GUARDS` 清单统一调度；另有 `gen-api-types.mjs`、`size-report.mjs`、`sync-embed.mjs`、`backend-root.mjs` 等非守卫脚本（条数以清单为准） |
| `ci/` | `check-contract.sh`（调用路径 ⊆ 契约 + 禁止绕过 client）、`budgets.json`（体积预算） |
| `public/` | 原样拷进 `dist/` 的静态资源：`favicon.svg` 与 `help/cli.json`（CLI / FAQ 正文运行期按需拉取，不编进 JS） |
| `.github/workflows/` · `.gitignore` | CI（check + audit 双 job）、忽略规则 |
| `README.md` | 本文件 |

| `src/` 子目录 | 用途 |
|---|---|
| `main.ts` | 启动、主题、全局错误兜底、`v-table-nav` 指令、生产构建的 API 版本协商（不一致只 `console.warn`） |
| `api/openapi.yaml` | ★ 接口契约副本（事实源在后端 `docs/api/openapi.yaml`，逐字节一致） |
| `api/gen/types.ts` | openapi-typescript 生成的契约类型，禁止手改 |
| `api/client.ts` · `api/endpoints.ts` · `api/types.ts` | fetch 封装（CSRF / 401 / 超时 / 幂等重试 / 错误码）；全部端点路径；`CapabilityMap` / `CAP` / `unsupportedReason` / 错误码分段 |
| `router/` | 路由（除登录 / 概览外懒加载、`requiresAuth` 与 cap+perm 守卫、兼容重定向、404 兜底、锚点滚动） |
| `stores/` | `auth.ts`（登录 / 会话 / CSRF / 偏好同步）与 `notifications.ts`（顶栏铃铛与通知页共用未读数） |
| `composables/` | 纯逻辑单一事实源（118 个非测试模块，与 Vue 无关、可单测） |
| `layouts/` | `MainLayout`（侧栏按能力矩阵渲染、顶栏、命令面板、主题 / 密度 / 时区偏好） |
| `components/` | **64 个** `.vue` 共享组件（含 `containers/` 下 7 个 Docker 弹窗） |
| `views/` | **34 个** `.vue` 页面（路由总览见下方「页面 / 路由」） |
| `styles/` · `test/` · `utils/` | 原生 CSS + 设计 token（`main.css` / `dialog-form.css`）、测试工具（apiFake / mount）、通用工具（密码 / 二维码 / LLM 校验等） |

### 本地产物与运行数据（`.gitignore` 忽略，可清理 / 可重建）

| 路径 | 来源 | 清理注意 |
|---|---|---|
| `node_modules/` | `pnpm install --frozen-lockfile` | 可删后重建，本地体积最大（约 140 M，随依赖增减浮动） |
| `dist/` | `pnpm build` 产物（带内容哈希） | **不能只删不补**：需按「build → 同步进后端 `web/dist`」补回，`check-embed-fresh.sh` 校验一致 |
| `coverage/` | `pnpm test:coverage` 覆盖率报告 | 可删后重建 |
| `.dev-frontend.log` | dev 运行日志 | 可直接清 |
| `.workbuddy/` | 本地工作区（测试日志、负向对照备份、验收截图） | 被忽略；清理前确认无在用的对照样本 |
| `_tmp_*` | 包管理器 / 工具临时残留（0 字节） | 未跟踪，勿用 `git add -A` 带进仓库 |

> 全项目「哪些能清 / 哪些不要发 Git」的完整分级见项目级索引
> `.workbuddy/docs/README.md` 的「目录用途、清理与 Git 边界」一节（不入库，本机可读）。
> 忽略规则事实源是本仓 `.gitignore`；清理前先出只读清单、备份、小批执行。

## 开发

基线为 **Node.js 26.15.0 LTS** 与 **pnpm 12.29.0**（`package.json` 的 `packageManager`；
CI 用 `pnpm/action-setup@v6` 与 `setup-node@v5` 固定同一版本）。

```bash
pnpm install --frozen-lockfile
pnpm dev      # Vite dev server，/api 与 WS 代理到后端 127.0.0.1:2083
pnpm build    # gen 契约类型 → vue-tsc --noEmit → vite build → 产物注释守卫 → 同步进后端 web/dist
pnpm size     # 体积门禁：首屏 110 KB / 单 chunk 350 KB（硬），全量 420 KB 警报 / 514 KB 硬线
make check    # 与 CI 同款：test contract check-gen-types build ui size
make audit    # 独立 job：pnpm audit 读 pnpm-lock.yaml（不加 --ignore / --audit-level）
make coverage # 可选：行覆盖率报告（刻意不进 check，不设通过阈值）
```

`pnpm build` 末尾的 `scripts/sync-embed.mjs` 会清空并重建 `../forkpanel-backend/web/dist`，
因此本地建议两仓同级；只跑前端单测不需要后端，跨仓源码守卫会经
`scripts/backend-root.mjs`（或 `PANEL_BACKEND_ROOT`）定位后端仓，找不到即报错而不是静默跳过。

## 页面 / 路由

登录后左侧菜单按 `capabilities` 与权限点渲染，共 **21 项**（事实源
`src/composables/navItems.ts`）。下表覆盖全部 **34 个** `.vue` 视图组件与对应路由
（30 个叶子页面 + 4 个宿主布局视图）：21 个一级入口、8 个二级 Tab 页（专业快照、进程管理、
软件、服务、服务详情、安全基线、任务中心、审计日志）、登录页、通知页与 404 兜底；
标题来自 `route.meta.title`。另有 8 条兼容重定向（`/system/expose` → `/expose`、
`/services` → `/services/software`、`/security` → `/firewall/baseline` 等），完整定义见
`src/router/index.ts`。

| 路由 | 标题 | 视图组件 |
|---|---|---|
| `/login` | 登录 | LoginView |
| `/` | 概览 | DashboardView |
| `/system` | 实时趋势 | SystemView（宿主 MonitorView） |
| `/system/pro` | 专业快照 | ProfessionalView |
| `/system/procs` | 进程管理 | ProcessesView |
| `/services/software` | 软件 | ServicesView |
| `/services/units` | 服务 | ServicesView |
| `/services/:unit` | 服务详情 | ServiceDetailView |
| `/sites` | 网站 | SitesView |
| `/apps` | 应用 | AppsView |
| `/waf` | WAF | WafView（页内三签：站点防护 / 策略模板 / 日志与告警） |
| `/certs` | 证书 | CertsView |
| `/files` | 文件 | FilesView |
| `/databases` | 数据库 | DatabasesView |
| `/containers` | 容器 | ContainersView |
| `/backups` | 备份 | BackupsView |
| `/firewall` | 防火墙规则 | FirewallView（宿主 SecurityCenterView） |
| `/firewall/baseline` | 安全基线 | SecurityView |
| `/cron` | 计划任务 | CronView（宿主 TaskCenterView） |
| `/cron/tasks` | 任务中心 | TasksView |
| `/logs` | 系统日志 | LogsView（宿主 LogCenterView） |
| `/logs/audit` | 审计日志 | AuditView |
| `/notifications` | 通知 | NotificationsView |
| `/terminal` | 终端 | TerminalView |
| `/assistant` | AI 助手 | AssistantView |
| `/settings` | 设置 | SettingsView |
| `/users` | 用户 | UsersView |
| `/expose` | 公网访问 | ExposeWizardView |
| `/dirs` | 目录与位置 | DirectoriesView |
| `/help` | 帮助 | HelpView |
| `*`（兜底） | 页面不存在 | NotFoundView |

> 本地验收截图统一放项目根 `.workbuddy/screenshots/`（工作目录，不入库、不随仓库分发）；
> 含凭据类画面（如 MFA 二维码）时勿外传。

## 契约同步规则

- 后端是契约**事实源**（`forkpanel-backend/docs/api/openapi.yaml`）；本仓
  `src/api/openapi.yaml` 必须逐字节一致（后端 `ci/check_openapi.py` 与前端构建链都会用到）。
- 后端改契约后，按下面三步同步（顺序不能反）：

```bash
cp ../forkpanel-backend/docs/api/openapi.yaml src/api/openapi.yaml
pnpm gen:types          # 调 openapi-typescript 生成 src/api/gen/types.ts
make check-gen-types    # CI 同款：重新生成后 git diff 必须为空
```

- `src/api/gen/types.ts` **禁止手改**；`src/api/types.ts` 里的手写类型（`CAP` /
  `CapabilityMap` / `unsupportedReason` / 错误码）仍需与契约保持同步，并会被
  `ci/check-contract.sh` 的路径扫描兜住明显漂移。

## 质量门禁

`make check` = `test` + `contract` + `check-gen-types` + `build` + `ui` + `size`，CI 与本地
共用同一份 Makefile，不会出现两套口径。

| 目标 | 内容 |
|---|---|
| `test` | Vitest（`src/**/*.test.ts`，当前 221 个测试文件；默认 node 环境，DOM 用例按需 jsdom） |
| `contract` | `ci/check-contract.sh`：前端静态调用路径必须已在契约声明；不得绕过 `api/client.ts` 直接 `fetch`；带扫描自检（契约 ≥100 条 / 前端 ≥50 条） |
| `check-gen-types` | 重新生成 `src/api/gen/types.ts` 并 `git diff --exit-code`，防止“契约改了、生成物没提交” |
| `build` | gen 类型 → `vue-tsc --noEmit` → `vite build` → `check-no-comments.mjs` → 同步后端 `web/dist` |
| `ui` | `run-ui-guards.mjs` 串行跑 **51 个** UI 守卫（清单唯一来源）。覆盖侧栏折叠、页面头、弹窗 / 遮罩 / 焦点、a11y 基础、CSS 变量与原生色、z-index、表格约定、页签吸顶、终端 CSP nonce、WAF 呈现 / 接线 / 布局、跨仓路径与版本等 |
| `size` | 解析 `dist/index.html` 的真实首屏资源：首屏 gzip ≤110 KB、单 chunk raw ≤350 KB 为硬判据；全量 >420 KB 只警告，>514 KB 失败（预算在 `ci/budgets.json`） |

`make audit` 是独立 job：`pnpm audit` 读锁文件，失败即红；禁止用 `--ignore` / `--audit-level`
缩小范围。CI 的 `check` job 会检出后端仓 main（跨仓守卫需要），再跑 `make check`。

## 已知约束

- **构建基线**：Node 26.15.0 LTS + pnpm 12.29.0；本地 Node 版本不同可能产生与 CI 不一致的
  构建产物（内嵌产物对字节敏感）。
- **构建产物只保留代码**：`vite.config.ts` 关闭产物注释（`rolldownOptions.output.comments:false`）
  并在构建期剥掉 HTML 注释；`scripts/check-no-comments.mjs` 在 build 末尾复核——dist 的
  js/css 出现带内容的注释即失败（空注释标签 `<!---->` 放行）。面板 dist 会被内嵌进二进制，
  注释是纯体积。
- **F12 看到 `<!---->` 属已知现象**：那是 Vue 3 在 `v-if` / `v-show` / `v-for` 处插入的 DOM
  锚点，字面量在 `vendor.*.js` 里、运行期才插入，不在发行 HTML 中，构建期剥不掉；收益低，
  不做专门消除。
- **CSP 口径（后端 `middleware.rs` 下发）**：`script-src 'self'` 严格（无 nonce、无
  `unsafe-inline`）；样式按 CSP3 拆成 `style-src-elem 'self' 'nonce-…'`（管 `<style>` /
  `<link rel=stylesheet>`，xterm 动态 `<style>` 经 `terminalTheme.xtermDocument` 挂 nonce）与
  `style-src-attr 'unsafe-inline'`（管 Vue 模板 `style="…"` 与 `setAttribute('style', …)`），
  另保留 `style-src 'self' 'unsafe-inline'` 给老浏览器兜底（该指令**不带** nonce）。
  ⚠ 绝不能写回 `style-src 'self' 'unsafe-inline' 'nonce-…'`：同指令内 nonce 与
  `unsafe-inline` 并存时后者被忽略，属性样式会被全部拦掉。`check-terminal-nonce.mjs` 钉死
  上述拆分与 `script-src` 绝不含 `unsafe-inline`。
- **`pnpm dev` 依赖后端**：`/api/v1`（含 WebSocket）默认代理到 `127.0.0.1:2083`，取自后端
  `deploy/config.toml` 的 `[server]`；`panel serve` 没有 `--bind` 参数，改地址请改配置或
  `--config` 指定。纯前端改动走 Vite HMR，无需重启后端。
- **构建会写后端目录**：`pnpm build` 末尾同步 `../forkpanel-backend/web/dist`，相当于修改了
  另一个仓库的工作区；只构建、不打算联动后端时请知悉这一点（`check-embed-fresh.sh` 会比对
  两端，避免发出旧前端）。
