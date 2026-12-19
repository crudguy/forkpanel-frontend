# ForkPanel（叉叉面板）· 轻量 Linux 服务器管理面板 · 前端

**技术栈**：Vue 3 `<script setup>` + TypeScript + Vite 6 + Pinia + vue-router 4
**形态**：构建期产出 `dist/`（带内容哈希），由后端（`forkpanel-backend`）编译期内嵌进单文件二进制，运行期零 Node 依赖。

> **分发与安装不在本仓库**：面板以单文件二进制分发（已内嵌本仓库 `dist/`），安装 / 升级由
> 后端仓库的 [`get-panel.sh`](https://github.com/crudguy/forkpanel-backend/blob/main/deploy/get-panel.sh)
> 一键完成。该 CLI 安装器现已支持**下载进度条（ETA）**与**断点续传**；完整说明见后端
> [`README.md`](https://github.com/crudguy/forkpanel-backend) 与
> [`docs/distribution.md`](https://github.com/crudguy/forkpanel-backend/blob/main/docs/distribution.md)。

> **换仓库 / 自建分发**：本仓 CI 按固定路径检出后端仓（`crudguy/forkpanel-backend`），
> 且 `scripts/check-cross-repo-paths.mjs` 会断言这条配置。迁移到新 GitHub 路径时，
> 本仓需改 `.github/workflows/ci.yml`、上述守卫断言与下方 README 链接；
> 后端仓还有安装器/CLI 下载源与签名密钥等改动。**完整清单与发版顺序见后端
> [`README.md` 的「换仓库 / 自建分发」一节](https://github.com/crudguy/forkpanel-backend#换仓库--自建分发迁移到新-github-组织或-fork)**。

---

## 本仓库职责（与后端彻底分离）

| 关注点 | 归属 |
|---|---|
| 界面与交互、能力矩阵驱动的菜单/按钮、SSE 消费、表单校验（前端侧） | **本仓库（前端）** |
| 业务逻辑、数据持久化、鉴权/RBAC/CSRF、OS 能力探测 | forkpanel-backend（后端） |

> **通信边界**：本仓库**只**通过 `https://<host>/api/v1/*`（REST + SSE）与后端通信，
> 不持有任何后端实现代码。两端唯一的"接口契约"是后端产出的
> [`src/api/openapi.yaml`](src/api/openapi.yaml)（OpenAPI 3.1，后端事实源的副本）。

## 产品定位与未实施范围

定位是**单机低配 VPS 的轻量运维面板**：单文件静态二进制 + 内嵌前端，前后端经 OpenAPI 契约分离；
`panel serve` 单实例 + 本地 SQLite 是主动取舍，不是待补的缺口。下表能力**当前未实施**；
后端仓 `docs/design-*.md` 的设计稿只记录取舍，不代表可用功能：

| 范围 | 状态 | 原因 / 说明 |
|---|---|---|
| 多节点纳管 / 集中运维 | 定位外，不做 | 单实例是主动取舍；`design-multi-node.md` 明确标注「设计稿（未实施）」，没有 `/api/v1/cluster/*` 路由注册 |
| 多租户虚拟主机 / 邮件 / FTP | 定位外，不做 | 与「单机运维面板」定位不符，不进补齐队列 |
| 插件 / 扩展生态 | 定位外，不做 | 动态加载会破坏「单文件静态二进制 + 内嵌前端」优势；`design-plugin-system.md` 同为未实施设计稿 |
| 完全无状态化 / 空闲按需启动 / 原生 PAM 权限 | 张力争议，不做 | 持久化任务、会话与审计依赖本地状态；只借理念，不照搬形态 |
| i18n 多语言 | 排期，未实施 | 属产品广度，不影响生产可用性；界面文案当前仅中文，能力位不伪装支持 |
| GPU / SMART 监控、FTS5 全文检索 | 排期，未实施 | 同上；能力位与契约不会伪装成已支持 |

> 历史审计文档中的「open 项 / 设计稿」可能仍描述上述能力；**以本表与当前代码为准**。
> 已闭环的历史缺口（dns-01、caddy 能力、外部告警、`/metrics` 等）不在此列。

## 关键纪律（CI 门禁校验）

1. **禁止平台判断**：前端不得写 `if (isLinux)` / `navigator.platform` / `target_os`。
   一切平台差异读后端下发的 `capabilities` 位（见 `src/api/types.ts` 的 `CAP` 与 `unsupportedReason`）。
2. **禁止 `v-html`**：后端内容一律用文本插值，杜绝 XSS。
3. **统一 HTTP 客户端**：所有请求走 `src/api/client.ts`（自动附加 `X-CSRF-Token`、处理 401/CSRF 失效、错误码映射）。
   禁止绕过 client 直接 `fetch`（门禁 `pnpm check:contract`，实现见 `ci/check-contract.sh`）。
4. **能力矩阵驱动 UI**：能力位 `supported=false` 时，对应菜单/按钮置灰（tooltip 显示原因），而非渲染成 0 或假数据。

## 目录

### 必需目录与文件（随仓版本控制，不可清理）

| 路径 | 用途 |
|---|---|
| `index.html` · `vite.config.ts` · `vitest.config.ts` · `tsconfig.json` | Vite 入口 / 构建配置 / 测试配置 / TS 配置 |
| `package.json` · `pnpm-lock.yaml` · `pnpm-workspace.yaml` | 依赖声明 / 锁文件 / pnpm 12.29.0 workspace 与依赖 overrides（安全修补用） |
| `Makefile` | 门禁单一事实源：`check: test contract build ui size`；CI 复用同一目标 |
| `src/` | 全部源码（下表） |
| `scripts/` | UI 守卫由 `run-ui-guards.mjs` 的 `UI_GUARDS` 清单统一调度（当前 50 个，含 `check-no-any-params`），另有 `size-report.mjs`、`gen-api-types.mjs`、`sync-embed.mjs`、`backend-root.mjs` 等非守卫脚本；**数量以 `UI_GUARDS` 清单为准**，不要写死 |
| `ci/` | `check-contract.sh`（调用路径 ⊆ openapi）、`budgets.json`（体积预算硬线） |
| `public/` | 原样拷进 `dist/` 的静态资源：`favicon.svg` 与 `help/` 下的帮助正文 JSON（正文不编进 JS，运行时按需拉取） |
| `.github/workflows/` · `.gitignore` | CI workflow（check + audit 双 job）、忽略规则 |
| `README.md` | 本文件 |

| `src/` 子目录 | 用途 |
|---|---|
| `main.ts` | 启动 + API 版本协商（仅生产构建；`/api/v1/version` 与前端 `API_VERSION` 不一致只 `console.warn`，不阻断启动） |
| `api/openapi.yaml` | ★ 接口契约副本（事实源在后端 `docs/api/openapi.yaml`，两端逐字节一致） |
| `api/client.ts` · `api/endpoints.ts` · `api/types.ts` | fetch 封装（CSRF / 401 / 错误码）；全部端点路径常量；`CapabilityMap` / `CAP` / `unsupportedReason` / 错误码分段 |
| `router/` | 路由（懒加载、`requiresAuth` 守卫、兼容重定向与 404 兜底） |
| `stores/` | `auth.ts`（登录 / 会话 / CSRF）与 `notifications.ts`（顶栏铃铛与通知页共用的未读数）；其余状态归 `composables/` |
| `composables/` | 纯逻辑单一事实源（与 Vue 无关、可单测） |
| `layouts/` | `MainLayout`（侧栏按能力矩阵渲染） |
| `components/` | 63 个 `.vue` 共享组件（含 `containers/` 下的 Docker 弹窗） |
| `views/` | 34 个 `.vue` 页面（路由总览见下方「页面 / 路由」） |
| `styles/` · `test/` · `utils/` | 原生 CSS + 设计 token、测试工具、通用工具 |

### 本地产物与运行数据（`.gitignore` 忽略，可清理 / 可重建）

| 路径 | 来源 | 清理注意 |
|---|---|---|
| `node_modules/` | `pnpm install --frozen-lockfile` | 可删后重建，本地体积最大（约 140 M，随依赖增减浮动） |
| `dist/` | `pnpm build` 产物（带内容哈希） | **不能只删不补**：需按「build → 同步进后端 `web/dist`」补回，`check-embed-fresh.sh` 校验一致 |
| `coverage/` | `pnpm test:coverage` 覆盖率报告 | 可删后重建 |
| `.dev-frontend.log` | dev 运行日志 | 可直接清 |
| `.workbuddy/` | 本地工作区（测试日志、负向对照备份、验收截图），按需创建、不入库 | 被忽略；清理前确认无在用的对照样本 |
| `_tmp_*` | 包管理器 / 工具临时残留（0 字节） | 未跟踪，勿用 `git add -A` 带进仓库 |

> 全项目「哪些能清 / 哪些不要发 Git」的完整分级见项目级索引 `.workbuddy/docs/README.md`
> 的「目录用途、清理与 Git 边界」一节（该目录不入库，只在本机工作区可读）。
> 忽略规则事实源是本仓 `.gitignore`；清理前先出只读清单、备份、小批执行。

## 开发

```bash
npm install --global pnpm@12.29.0
pnpm install --frozen-lockfile
pnpm dev      # Vite dev server，/api 代理到后端 127.0.0.1:2083
pnpm build    # vue-tsc + vite build + 产物无注释守卫 → dist/
pnpm size     # 体积预算：首屏 gzip ≤110 KB / 单 chunk raw ≤350 KB / 全量 gzip 硬线 505 KB
make check                # CI 同款：test contract build ui size
make audit                # 独立 job：pnpm audit 扫 pnpm-lock.yaml（不加 --ignore / --audit-level）
```

## 页面 / 路由

登录后左侧菜单按 `capabilities` 渲染，共 21 项（事实源 `src/composables/navItems.ts`，含「公网访问」「目录与位置」「帮助」）。下表覆盖全部路由：这 21 项、8 个二级 Tab 页（如 `/system/pro`、`/firewall/baseline`、`/services/:unit`）、登录页与通知页，以及 404 兜底；标题来自 `route.meta.title`。另有 8 条兼容重定向（`/system/expose` → `/expose`、`/services` → `/services/software`、`/security` → `/firewall/baseline` 等）；完整定义见 `src/router/index.ts`：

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
| `/waf` | WAF | WafView |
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

> 本地验收截图统一放项目根 `.workbuddy/screenshots/`（工作目录，不入库、不随仓库分发）；含凭据类画面（如 MFA 二维码）时勿外传。

## 契约同步规则

- 后端是契约**事实源**（`forkpanel-backend/docs/api/openapi.yaml`）。
- 后端改契约后，需把最新 `openapi.yaml` 同步到本仓库 `src/api/openapi.yaml`。
- 前端 `types.ts` 中的 TS 类型须与 openapi 的 schema 保持一致（手工同步；接入 openapi-typescript 后可自动生成）。

## 已知约束

- 构建基线为 Node.js 26.15.0 LTS 与 pnpm 12.29.0；CI 通过 `pnpm/action-setup@v6` 固定 pnpm 版本。提交前跑 `make check`（test + contract + build + ui + size），`make audit` 是独立 job。
- **构建产物只保留代码**：`vite.config.ts` 设 `esbuild.legalComments:'none'`，`scripts/check-no-comments.mjs` 在 build 末尾复核——dist 的 js/css 里出现任何**法务注释**即失败（含 `/*! */` / `@license` 法务注释）。面板的 dist 会被内嵌进后端二进制，注释是纯体积。
- **F12 看到 `<!---->` 属已知现象，不是缺陷**：那是 Vue 3 运行时在 `v-if` / `v-show` / `v-for` 处插入的 DOM 占位符（锚点），字面量字符串打进 `vendor.*.js`，JS 执行后插进 DOM，不在发行产物里、构建期剥不掉。`check-no-comments.mjs` 已放行空注释标签 `<!---->`，只拦**带内容的注释** `<!-- foo -->`（开发说明若被写进 HTML 注释会在此处判红）。想彻底消除 `<!---->` 需把所有 `v-if` 改条件渲染，收益低（纯视觉）且牺牲可读性，不做。
- **CSP 口径（后端 middleware.rs 下发）**：`script-src 'self'` 严格（无 nonce、无 `unsafe-inline`——CSP 真正的 XSS 防线）；样式按 CSP3 拆成互不冲突的两条指令：`style-src-elem 'self' 'nonce-...'` 管 `<style>`/`<link rel=stylesheet>`（xterm 动态 `<style>` 经 `terminalTheme.xtermDocument` 挂 nonce），`style-src-attr 'unsafe-inline'` 管属性式内联样式（Vue 模板 `style="..."`、`setAttribute('style', ...)`；nonce 对 style 属性无效，只能由 attr 指令放行）。另保留 `style-src 'self' 'unsafe-inline'` 作为不认 `style-src-elem/attr` 的老浏览器回退（该指令**不带** nonce，否则 `unsafe-inline` 会被浏览器忽略）。⚠ 绝不能写回 `style-src 'self' 'unsafe-inline' 'nonce-...'`：同指令内 nonce 与 `unsafe-inline` 并存时后者被忽略，发行版里属性样式会全部被拦。守卫 `scripts/check-terminal-nonce.mjs` 钉死上述拆分与 `script-src` 绝不含 `unsafe-inline`。
- `pnpm dev` 依赖后端 `panel serve` 提供 `/api/v1`（默认监听 `127.0.0.1:2083`，取自后端仓 `deploy/config.toml` 的 `[server]`；`serve` 没有 `--bind` 参数，改地址请改配置或 `--config` 指定）；纯前端改动走 Vite HMR，无需重启后端。
