/**
 * 帮助中心的内容（纯数据 + 纯函数）。
 *
 * 为什么单独成 `.ts`：vitest 只收 `src/**\/*.test.ts` 且没有 vue 插件，纯数据住在
 * `.vue` 里就只能靠肉眼核对。内容一旦与真实功能漂移（菜单改名了、路由换了、
 * 命令改参数了），页面不会报错，只会**理直气壮地说错话**——比没有帮助页更糟。
 *
 * 单一事实源口径：
 * - 「模块速览」的**标签 / 图标 / 顺序**全部取自 `navItems.ts`，本文件只维护说明，
 *   键为路由 path。新增/删除菜单时，`helpContent.test.ts` 会因「有菜单没说明」或
 *   「有说明没菜单」变红，不必靠人记得来改这里。
 * - 「常用操作」只记 `to + 标题 + 描述`，能力位与权限点同样回查 `navItems`。
 * - 「终端命令」与「常见问题」的正文已外置到 `public/help/cli.json`（见 `HelpDocs`），
 *   不编进 JS；`helpContent.test.ts` 直接读该文件，钉住关键命令与高危提示在场，
 *   防止删改后悄悄失真。
 */
import { NAV_ITEMS } from './navItems'

export interface ModuleDoc {
  to: string
  label: string
  icon: string
  desc: string
}

export interface QuickTask {
  to: string
  title: string
  desc: string
}

export interface FaqItem {
  q: string
  a: string
}

/** 一条终端命令：用途 / 场景 / 参数 / 前置 / 注意，字段齐全才能独立完成任务。 */
export interface CliCommand {
  /** 完整写法，含必要参数占位，如 `panel backup --out <路径>` */
  cmd: string
  /** 一句话用途 */
  purpose: string
  /** 什么时候该用它 */
  when: string
  /** 关键参数（每项形如「--xxx：作用」）；无参数则留空数组 */
  params: string[]
  /** 权限、停机、组件等前置条件；无特殊前置写「无特殊前置」 */
  requires: string
  /** 注意事项与常见异常提示 */
  caution: string
  /** 高危操作：改完可能覆盖数据 / 影响整台服务器，界面上标红 */
  risk?: boolean
}

/** 终端命令按运维流程分组，便于「按想做的事」查到命令。 */
export interface CliGroup {
  title: string
  lead: string
  commands: CliCommand[]
}

/**
 * 每个菜单的说明（键 = `navItems.ts` 的 `to`）。
 *
 * 文案纪律：只写**页面里真有的东西**，不写"规划中"的能力。能力位不支持的模块
 * 由侧边栏置灰并给出原因，帮助页不重复判定，也绝不承诺"即将支持"。
 * 每条按「是什么 / 什么时候用 / 注意什么」写，避免只写名词让人仍不知道能干嘛。
 */
const MODULE_DESC: Record<string, string> = {
  '/': 'CPU、内存、磁盘、负载与网络的实时总览，用于快速判断服务器是否异常。排障时先看这里确认是整体负载还是单一资源告警。',
  '/system': '实时曲线、磁盘占用、性能快照与进程管理。定位 CPU 或内存长期偏高时，用曲线看趋势、用进程列表找占用者；结束进程前先确认它的用途。',
  '/services': '系统软件包与 systemd 软件的安装、启停、日志和配置。装软件、重启服务或查服务为什么起不来时在这里操作；「软件与服务」与「应用」是两套不同概念。',
  '/apps': '托管应用的运行与域名绑定，绑定后即可通过域名访问。适合把面板管理的进程对外提供访问；域名需先解析到本机。',
  '/sites': '创建网站：静态、反向代理、PHP、跳转与多路由。新建站点先选类型并绑定域名，需要 HTTPS 时再到「证书」页申请。',
  '/waf': '为站点配置内置 WAF 规则集（非 ModSecurity）与访问控制：档位、CC 限速、并发连接、IP 名单、方法白名单和按路径限速，可用策略模板批量套用；威胁日志与告警在「日志与告警」页签。',
  '/certs': 'HTTPS 证书的申请、续期与信任管理。给站点启用 HTTPS 前先确认域名可解析；使用自签证书时需先把根证书加入信任。',
  '/databases': '数据库连接、只读数据浏览与只读 SQL 控制台。SQLite 内建，其余引擎依赖本机客户端；面板不提供写入数据入口，备份/恢复按连接操作，恢复仅 SQLite 可就地完成。',
  '/containers': '容器、镜像与编排项目的管理。按项目启动、停止或重启服务；停止不会删除数据卷，编排文件里的具名卷需在顶层声明。',
  '/backups': '备份计划、手动备份与数据恢复。改重要配置前可先手动备份；恢复会覆盖现有数据，需输入确认词，面板自身的数据要在服务器上恢复。',
  '/files': '在线浏览、编辑、上传与下载文件。可直接修改文本文件，改配置前先备份一份，避免改错后服务起不来。',
  '/firewall': '端口放行、fail2ban 入侵防御与安全基线。安全基线页还管理 SSH 端口、活跃会话和两步验证（MFA）；修改端口规则后需点「应用」生效。',
  '/expose': '通过域名与 HTTPS 将服务安全地开放到公网。默认不暴露任何端口；撤销暴露只撤反代、面板仍绑回环，不等于卸载面板。',
  '/logs': '系统、应用、网站、WAF 与 SSH 登录日志的统一入口，支持过滤、统计与实时跟随；操作记录（审计）也在这里。排障时先按时间定位报错，再核对此前改过什么。',
  '/cron': '定时任务与后台任务中心，可查看执行进度。用于周期备份、清理或脚本执行；任务没跑先查启用状态与上次执行结果。',
  '/terminal': '内置多页签 Web 终端，以面板进程身份执行命令，属高危操作。每个标签是独立会话，受并发上限与 15 分钟空闲断开约束；含快捷命令，清屏只清本机缓冲。',
  '/assistant': '基于系统现状给出诊断建议，不自动执行。把它当排障线索，执行前仍需自己确认建议是否适合当前环境。',
  '/users': '面板账号与角色分配：新建/编辑/禁用账号、目录白名单、查看 MFA 状态；角色权限定义在「设置 → 角色权限」，MFA 开关在「防火墙 → 安全基线」；内置 owner 账号受保护。',
  '/dirs': '面板、数据、日志与 Web 服务器的实际落点，均来自运行时配置。排障、手工备份或迁移前先在这里确认路径，不要凭默认路径猜测。',
  '/settings': 'AI 接入、面板维护（公网 IP 核准）、角色权限与能力矩阵。升级/重启在右上角版本号入口；部署级参数需改 config.toml；卸载本体需在服务器用 panel uninstall。',
  '/help': '常用操作、模块说明、终端命令与常见问题（即本页）。从侧边栏「帮助」随时返回，内容会随权限过滤，只显示当前账号可用的入口。',
}

/** 模块速览：标签与图标直接复用导航项，不在此重复维护。 */
export const MODULE_DOCS: ModuleDoc[] = NAV_ITEMS.map((n) => ({
  to: n.to,
  label: n.label,
  icon: n.icon,
  desc: MODULE_DESC[n.to] ?? '',
}))

/**
 * 常用操作：新手最常问的「这件事到底在哪做」。
 *
 * 只放**确实有对应页面**的条目（测试会校验 `to` 必须存在于导航项），
 * 描述里写清前置条件与后果，避免"点进去才发现要先做别的"。
 * ⚠ 前两条保持为 /sites、/certs：权限过滤测试用它们验证「只留 site.view」。
 */
export const QUICK_TASKS: QuickTask[] = [
  { to: '/sites', title: '上线一个网站', desc: '选网站类型并绑定域名即可通过域名访问；域名需先解析到本机，要 HTTPS 再配证书。' },
  { to: '/certs', title: '给站点配 HTTPS', desc: '申请证书并自动续期；用自签证书时需先信任根证书，否则浏览器仍会报不安全。' },
  { to: '/waf', title: '配置 WAF 防护', desc: '按站点设置档位、CC 限速、连接数与 IP 名单；可存成策略模板批量套用，威胁日志需站点开独立 access log。' },
  { to: '/firewall', title: '放行或关闭端口', desc: '修改规则后需点「应用」生效；放行新服务端口时别关掉当前连接所用端口。' },
  { to: '/cron', title: '定时执行任务', desc: '按设定周期自动执行备份、清理或脚本；任务没跑先看启用状态和上次执行结果。' },
  { to: '/backups', title: '建立备份计划', desc: '设定周期与保留份数；改站点、防火墙等重要配置前可先手动备份以便回滚。' },
  { to: '/logs', title: '排查故障', desc: '先看系统日志按时间定位报错，再看应用 / 站点 / WAF / SSH 日志与操作记录，确认此前改过什么。' },
  { to: '/files', title: '改配置或传文件', desc: '用内置编辑器直接修改文本文件；改前先备份，改错时还能退回原配置。' },
  { to: '/containers', title: '用编排跑服务', desc: '按项目启动、停止或重启服务；停止不会删除数据卷，具名卷须在编排文件顶层声明。' },
  { to: '/dirs', title: '查面板装在哪 / 数据在哪', desc: '查看面板、数据、日志与 Web 服务器的实际落点，排障或迁移前先确认，别猜默认路径。' },
]

/**
 * 按当前权限/能力过滤常用操作。
 *
 * 为什么是「过滤」而不是「置灰」：这是**快捷入口**，不是导航清单——把用户
 * 永远进不去的入口摆一排灰按钮，只会让人以为是故障；模块本身在侧边栏仍在
 * （置灰 + 悬停给出原因），想查"为什么进不去"去那里看。
 *
 * `whyDisabled` 由调用方传入（组件里是 `auth.whyDisabled`），这样这段选择逻辑
 * 是纯函数，能直接测「全可用 / 全不可用 / 部分可用」三条分支。
 */
export function pickQuickTasks(
  whyDisabled: (cap: string, perm: string) => string | null,
  whyDisabledForPath?: (to: string) => string | null,
): Array<QuickTask & { icon: string }> {
  return QUICK_TASKS.flatMap((t) => {
    const nav = NAV_ITEMS.find((n) => n.to === t.to)
    // 找不到对应导航项属于内容错误，测试会拦；运行期直接跳过，不渲染死链接。
    if (!nav) return []
    // 权限点允许写成数组（有任一即可，见 NavDef）。数组形没法塞进「单权限」签名里，
    // 交给侧栏同一判据 whyDisabledForPath（HelpView 传 auth→navPolicy 那个）。
    // 没传（纯函数测试里）时退化为逐项判：任一通过即可。
    if (Array.isArray(nav.perm)) {
      const blocked = whyDisabledForPath
        ? whyDisabledForPath(nav.to)
        : (nav.perm.every((p) => whyDisabled(nav.cap, p) !== null) ? '权限不足' : null)
      if (blocked) return []
    } else if (whyDisabled(nav.cap, nav.perm)) return []
    return [{ ...t, icon: nav.icon }]
  })
}

/**
 * 终端命令 / 常见问题的**外置内容**（`public/help/cli.json`）。
 *
 * 这部分文案占帮助页的大部分字节，且只有进帮助页才需要；发布为独立 JSON、由
 * 运行时拉取，不再编进 JS（回收的字节与取舍见 `ci/budgets.json`）。
 * 类型仍留在本文件，内容与结构由 `helpContent.test.ts` 守。
 */
export interface HelpDocs {
  CLI_GLOBALS: string[]
  CLI_GROUPS: CliGroup[]
  FAQS: FaqItem[]
}

/** 外置内容路径：`public/help/cli.json` → 站点根 `/help/cli.json`。 */
export const HELP_DOCS_PATH = '/help/cli.json'
