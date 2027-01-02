<script setup lang="ts">
/**
 * 容器（Docker）——列举 / 镜像 / 创建 / 生命周期 / 安装 / 加组 / 备注。
 *
 * 能力边界的处理是本页的重点：
 * `container.manage` 由后端按 **Docker 守护进程 socket 可达性** 判定，而不是
 * "装了 docker 没有"。所以这里必须区分两种不可用，并给出**可操作的**引导。
 *
 * 关键原则（方案 C 收尾）：诊断不是让用户"复制命令去终端执行"，而是**可视化点点点**——
 * `daemon_unreachable` 下直接给三个按钮（启动 Docker 服务 / 把面板用户加入 docker 组 /
 * 重启面板），后端按面板进程真实身份执行，用户无需手敲任何命令。
 *
 * 已开放：创建容器（`docker create`，默认不启动；禁特权/`/`/etc`/proc/sys/var/run/docker.sock
 * 挂载 + 二次确认词「创建容器」）、拉取镜像、删除镜像（`docker rmi` **不带 `-f`**，
 * 被容器引用时须先删除相关容器）。已开放日志查看（`docker logs`，只读最近 N 行，需 container.view）、资源用量快照
 * （`docker stats --no-stream --all`，「资源」Tab，需 container.view；实时感由 3s 轮询近似）、
 * 网络列举（`docker network ls --no-trunc`，「网络」Tab，需 container.view；只读、不自动轮询）、
 * 卷列举（`docker volume ls`，「卷」Tab，需 container.view；只读、不自动轮询）、
 * Compose 项目列举（`docker compose ls --all --format json`，「Compose」Tab，需
 * container.view；只读、不自动轮询）。
 * 已开放：Compose 生命周期写操作（up / stop / restart / down，见 ComposeTab 的确认流）
 * 与面板编排 stack（GET·PUT `/containers/stacks`，见 StackEditorDialog）。
 * 已开放：**编辑资源限制**（`docker update`，见 EditContainerDialog）——只含
 * CPU 配额 / 内存上限 / 重启策略三项，容器行「编辑」入口，需 container.manage。
 * ⚠ 这三项之外（image / ports / env / volumes / cmd / privileged）`create` 后固化，
 * Docker 无命令可改，只能删容器重建；且**不能把限制改回"不限制"**
 * （`docker update` 传 0 会被静默忽略）。
 * 已开放：**进入容器终端**（`docker exec -i -t`，容器行「终端」入口，见 ContainerExecDialog，
 * 需 system.manage + 容器能力位）——docker socket 等价宿主 root，按更高权限口径放行。
 * **仍不提供**（非安全刻意排除）：网络的创建/删除与容器接入/断开、卷的创建/删除、
 * compose 项目级 `logs`（容器级日志已开放；项目级请用 `docker compose logs` CLI）。
 */
import { ref, onUnmounted, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { CAP } from '@/api/types'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import HintTip from '@/components/HintTip.vue'
import Icon from '@/components/Icon.vue'
import HelpBtn from '@/components/HelpBtn.vue'
import TabBar from '@/components/TabBar.vue'
import HelpDrawer from '@/components/HelpDrawer.vue'
import { toast } from '@/composables/useToast'
import { usePolling } from '@/composables/usePolling'
import { useEventStream } from '@/composables/useEventStream'
import { createInstallProgress, fmtElapsed } from '@/composables/installProgress'
import { waitForRecovery, fetchAppVersion } from '@/composables/serviceResume'
import ImagesTab from '@/components/containers/ImagesTab.vue'
import StatsTab from '@/components/containers/StatsTab.vue'
import NetworksTab from '@/components/containers/NetworksTab.vue'
import VolumesTab from '@/components/containers/VolumesTab.vue'
import ContainersTab from '@/components/containers/ContainersTab.vue'
import ComposeTab from '@/components/containers/ComposeTab.vue'
import { COMPOSE_ACTIONS_TEXT } from '@/composables/composeActions'

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const TAB_KEYS = ['containers', 'images', 'stats', 'networks', 'volumes', 'compose'] as const
type TabKey = typeof TAB_KEYS[number]
/** ?tab= 白名单校验：非法值回退「容器」，不让 query 决定任意字符串 */
function tabFromQuery(v: unknown): TabKey {
  return typeof v === 'string' && (TAB_KEYS as readonly string[]).includes(v) ? v as TabKey : 'containers'
}
const tab = ref<TabKey>(tabFromQuery(route.query.tab))
// 顶部 Tab（容器/镜像/资源/网络/卷/Compose）走本地状态，复用通用 TabBar 组件（细分段控件 + 渐变激活），
// 与主机监控等页面外观统一；图标位可选，激活态白底上随 currentColor 变白。
const tabs = [
  { value: 'containers', label: '容器', icon: 'server' },
  { value: 'images', label: '镜像', icon: 'disk' },
  { value: 'stats', label: '资源', icon: 'gauge' },
  { value: 'networks', label: '网络', icon: 'network' },
  { value: 'volumes', label: '卷', icon: 'database' },
  { value: 'compose', label: 'Compose', icon: 'tasks' },
]
const helpOpen = ref(false)
// 安装 Docker：诊断分支下的交互状态
const installBusy = ref(false)
const installTaskId = ref<string | null>(null)
const installError = ref('')
// 安装完成后的自动收尾（刷新能力位 → 启服务 / 加组 / 重启面板 → 直接进入容器管理）
const finalizeBusy = ref(false)
const finalizeError = ref('')

// ── 安装就地进度（2026-10-30）：一键安装的下载/安装全程反馈 ──
// 数据源：任务 SSE（/events/tasks，progress/log/finished，按任务 id 过滤）+
// 任务详情轮询兜底终态（SSE 断线/丢事件也不至于永远转圈）。
// 无 task.view 权限时退化为只显示已用时（绝不假装有进度），状态机见
// composables/installProgress.ts。
const canTrackTask = computed(() => auth.can('task.view'))
const {
  phase: installPhase, percent: installPct, message: installMsg,
  stage: installStage, eta: installEta, elapsedMs: installElapsed,
  stalled: installStalled,
  start: installProgStart, taskAccepted: installProgAccepted,
  onProgress: installProgProgress, onLog: installProgLog,
  onFinished: installProgFinished, tick: installProgTick,
} = createInstallProgress()

// 安装任务流：生命周期（重连计数 / 上限 / 卸载清理）统一在 useEventStream，
// 这里只按 taskId 过滤并写进度。此前 onerror 是空实现——断网后进度条停在半路，
// 只有 4s 终态轮询在后台默默兜底，页面上看不出"实时推送已经没了"（审计 P7）。
const installStream = useEventStream({
  url: () => API.events.tasks(),
  events: {
    progress: (ev) => {
      const d = parseEv<{ id: number; percent: number; message: string | null }>(ev)
      if (!d) return
      if (String(d.id) === installTaskId.value) installProgProgress(d.percent, d.message ?? '')
    },
    log: (ev) => {
      const d = parseEv<{ id: number; line: string }>(ev)
      if (!d) return
      if (String(d.id) === installTaskId.value) installProgLog(d.line)
    },
    finished: (ev) => {
      const d = parseEv<{ id: number; state: string }>(ev)
      if (!d) return
      if (String(d.id) === installTaskId.value) { installProgFinished(d.state); closeInstallEs() }
    },
  },
  // 断线超限后如实说明「已退回定时查询」：终态仍由 pollInstallTerminal 兜底，功能不中断。
  onGiveUp: (retries) => {
    installMsg.value = `任务进度实时推送已断开（连续 ${retries} 次重连失败），已回退为定时查询`
  },
})

function closeInstallEs() { installStream.close() }
/** 单帧解析：坏帧直接丢弃，不阻断后续事件（与软件页 SSE 同口径）。 */
function parseEv<T>(ev: MessageEvent): T | null {
  try { return JSON.parse(ev.data) as T } catch { return null }
}
function startInstallTracking() {
  closeInstallEs()
  if (!canTrackTask.value) return
  installStream.open()
}
/** 终态兜底轮询：SSE 断线/丢事件时也能落到 done/failed。 */
async function pollInstallTerminal() {
  if (installPhase.value !== 'running' || !installTaskId.value) return
  try {
    const t = await api.get<{ state: string }>(API.tasks.get(Number(installTaskId.value)))
    if (t.state !== 'running' && t.state !== 'queued') {
      installProgFinished(t.state)
      closeInstallEs()
    }
  } catch { /* 静默：下一轮再试 */ }
}
// 1s 心跳驱动已用时/ETA/停滞判断；4s 轮询兜底终态。隐藏页暂停由 usePolling 统一管。
// 两条链都只在安装真正运行时才需要：此前无 enabled 门控，容器页常驻每秒唤醒一次
// （installProgTick 内部再 return），空闲页也一直有定时器。
usePolling({ fn: () => installProgTick(), ms: 1_000, enabled: () => installPhase.value === 'running' })
usePolling({ fn: () => void pollInstallTerminal(), ms: 4_000, enabled: () => installPhase.value === 'running' })
onUnmounted(closeInstallEs)

// 诊断分支下的"修复"交互状态（daemon_unreachable：把复制命令换成按钮）
const fixBusy = ref(false)
const fixError = ref('')
const startOpen = ref(false)
const joinOpen = ref(false)
const restartOpen = ref(false)

const supported = computed(() => auth.supported(CAP.CONTAINER_MANAGE))
const canManage = computed(() => auth.enabled(CAP.CONTAINER_MANAGE, 'container.manage'))
/** 日志是读操作：有 container.view 即可查看，不需要 container.manage。 */
const canViewLogs = computed(() => auth.can('container.view'))
/** 进容器（docker exec）：终端能力 + daemon 可达 + **system.manage**。
 *  ⚠ 刻意不用 container.manage：容器内是 root，而 docker socket 本身等价宿主 root，
 *  后端就是按 SYSTEM_MANAGE 放行的（见 routes/containers.rs 的 exec_ws 文档），
 *  前端若按 container.manage 置灰，会把 operator 引到一个必然 403 的按钮上。 */
const canExec = computed(() =>
  auth.supported(CAP.TERMINAL_MANAGE)
  && auth.supported(CAP.CONTAINER_MANAGE)
  && auth.can('system.manage'))
/** 不可用原因机器码（来自能力位 reason）。菜单常亮，进入后据此分流展示。 */
const unavailableReason = computed(() => auth.capabilities[CAP.CONTAINER_MANAGE]?.reason ?? undefined)
/** 修复动作需要的权限点（启动/重启服务用 service.manage，加组用 container.manage）。 */
const canService = computed(() => auth.can('service.manage'))
const canJoin = computed(() => auth.can('container.manage'))

/** 把后端的机器码 reason 翻成可执行的建议——"不支持"三个字对用户毫无帮助。 */
const unavailableHint = computed(() => {
  const r = unavailableReason.value
  switch (r) {
    case 'binary_missing':
      return '宿主机未安装 Docker。点击“安装 Docker”将自动安装并启动服务，完成后直接进入容器管理。'
    case 'daemon_unreachable':
      return '已检测到 docker 命令，但守护进程不可达：面板进程不在 docker 组，或 Docker 服务未运行。点击下方按钮依次操作即可管理容器，无需手敲命令。'
    default:
      return undefined
  }
})

/** 点击即安装 Docker（经后端任务队列；确认词由前端自动携带，用户无需手输）。 */
async function doInstall() {
  if (installBusy.value || finalizeBusy.value) return
  installBusy.value = true; installError.value = ''; finalizeError.value = ''; installTaskId.value = null
  installProgStart()
  try {
    const r = await api.post<{ task_id: string; package: string }>(
      API.containers.install(), { confirm_token: '安装 Docker' })
    installTaskId.value = r.task_id
    installProgAccepted()
    startInstallTracking()
    // 进度卡就地反馈下载/安装全程（含失败重试入口）
  } catch (e) {
    installError.value = errorText(e)
    installProgFinished('fail')
  }
  finally { installBusy.value = false }
}

/**
 * 安装成功后的自动收尾：刷新能力位；仍不可达则自动启服务 / 加组 / 重启面板，
 * 最终直接展示容器管理页——不再让用户手动「加组 → 重启 → 刷新」。
 */
async function finalizeInstall() {
  finalizeBusy.value = true
  finalizeError.value = ''
  try {
    await auth.refreshCapabilities()
    if (supported.value) return // 能力位已恢复 → 直接渲染容器管理页
    const reason = auth.capabilities[CAP.CONTAINER_MANAGE]?.reason
    if (reason === 'binary_missing') {
      finalizeError.value = '安装任务已完成，但未检测到可用的 Docker，请到「任务」页查看日志后重试。'
      return
    }
    if (reason !== 'daemon_unreachable') return
    // ① 守护进程未运行：启动 Docker 服务后再刷新
    if (canService.value) {
      try { await api.post(API.services.start('docker'), {}) } catch { /* 已在运行或启动中，交给下方刷新判定 */ }
      await auth.refreshCapabilities()
      if (supported.value) return
    }
    // ② 非 root 面板不在 docker 组：加入后需重启面板使新组生效
    if (!canService.value && !canJoin.value) {
      finalizeError.value = 'Docker 已安装但守护进程仍不可达，当前账号无权自动修复，请联系管理员。'
      return
    }
    if (!canJoin.value) return
    const r = await api.post<{ user: string }>(
      API.containers.joinDockerGroup(), { confirm_token: '加入 docker 组' })
    if (r.user === 'root') {
      // root 无需组权限：仍不可达是守护进程自身问题，留给诊断分支处理
      finalizeError.value = 'Docker 守护进程仍不可达，请检查 Docker 服务状态或到「任务」页查看日志。'
      return
    }
    if (!canService.value) {
      finalizeError.value = `已将面板用户「${r.user}」加入 docker 组，重启面板后生效。`
      return
    }
    closeInstallEs()
    try { await api.post(API.services.restart('panel'), {}) } catch { /* 重启瞬间连接被切断属预期 */ }
    await waitForRecovery({
      probe: fetchAppVersion,
      rule: { kind: 'after-down' },
      intervalMs: 1000,
      timeoutMs: 40_000,
      onTimeout: () => { finalizeError.value = '面板重启后 40 秒内未恢复，请稍后刷新本页重试' },
    })
  } catch (e) {
    finalizeError.value = errorText(e)
  } finally {
    finalizeBusy.value = false
  }
}
// 安装任务一进入完成态就自动收尾
watch(installPhase, (p) => { if (p === 'done') void finalizeInstall() })

/** 可视化修复①：启动 Docker 服务（复用 services/docker/start）。 */
async function startDocker() {
  startOpen.value = false
  fixBusy.value = true; fixError.value = ''
  try {
    await api.post(API.services.start('docker'), {})
    await auth.refreshCapabilities()
    if (!supported.value) {
      toast('Docker 服务已启动，但守护进程仍不可达：请继续「把面板用户加入 docker 组」并重启面板。')
    }
  } catch (e) { fixError.value = errorText(e) }
  finally { fixBusy.value = false }
}

/** 可视化修复②：把面板运行用户加入 docker 组（后端按面板进程身份执行，非登录用户）。 */
async function joinGroup() {
  joinOpen.value = false
  fixBusy.value = true; fixError.value = ''
  try {
    const r = await api.post<{ user: string }>(API.containers.joinDockerGroup(), { confirm_token: '加入 docker 组' })
    toast(`已将面板用户「${r.user}」加入 docker 组，请点击「重启面板」使新组生效。`)
  } catch (e) { fixError.value = errorText(e) }
  finally { fixBusy.value = false }
}

/** 可视化修复③：重启面板使新组生效（重启期间面板短暂不可用，稍后重新登录）。 */
async function restartPanel() {
  restartOpen.value = false
  fixBusy.value = true; fixError.value = ''
  toast('面板正在重启，稍后请重新登录。')
  try {
    await api.post(API.services.restart('panel'), {})
  } catch (e) {
    // 重启成功时面板进程先断开再起，前端可能收不到 200；以 notice 为准，不报错
    fixError.value = errorText(e)
  }
  finally { fixBusy.value = false }
}


function switchTab(t: string) {
  // 各 Tab 的子组件在 active 变真时自己拉数据（见 components/containers/*Tab.vue）
  const k = tabFromQuery(t)
  tab.value = k
  // 深链：页签写入 ?tab=，刷新 / 分享 / 前进后退都能回到同一页
  void router.push({ query: { ...route.query, tab: k } })
}
// 浏览器前进/后退或外部深链进入时，把 query 同步回本地 tab
watch(() => route.query.tab, (v) => {
  const k = tabFromQuery(v)
  if (k !== tab.value) tab.value = k
})

</script>

<template>
  <div class="list-fill">
    <!-- 不可用：诊断/引导视图（菜单已常亮，不置灰）。按 reason 分流展示。 -->
    <div v-if="!supported" class="diag">
      <!-- 空态布局（2026-12-31）：本卡是整页唯一内容 → 图标徽 + 标题 + 说明 + 动作居中呈现；
           「?」钉在卡右上角不参与居中流（原先是头行 flex 左对齐，宽卡配整页留白显得空荡）。 -->
      <HelpBtn class="diag-help" sm title="容器说明" aria-label="容器说明" :expanded="helpOpen" @click="helpOpen = true" />
      <div class="diag-icon"><Icon name="docker" :size="26" /></div>
      <h3 v-if="unavailableReason === 'binary_missing'">本机未安装 Docker</h3>
      <h3 v-else-if="unavailableReason === 'daemon_unreachable'">Docker 守护进程不可达</h3>
      <h3 v-else>当前环境不支持容器管理</h3>
      <p class="diag-hint">{{ unavailableHint || '该环境暂不满足容器管理的前置条件。' }}</p>

      <!-- binary_missing：一键安装并启用（点击即执行，完成后自动进入容器管理） -->
      <div v-if="unavailableReason === 'binary_missing'" class="diag-actions">
        <button class="btn-primary" :disabled="installBusy || finalizeBusy" @click="doInstall">
          <Icon name="download" :size="15" /> 安装 Docker
        </button>
      </div>

      <!-- daemon_unreachable：可视化修复（按钮代替"复制命令去执行"） -->
      <div v-else-if="unavailableReason === 'daemon_unreachable'" class="diag-actions">
        <!-- 说明段落收进气泡：修法说明与权限原因都挂在按钮组旁，不常驻占两行。 -->
        <HintTip wide label="修复操作说明">
          <p>点击下方按钮依次修复即可管理容器：</p>
          <p v-if="!canService && !canJoin">需要服务管理（service.manage）与容器管理（container.manage）权限才能执行修复操作。</p>
        </HintTip>
        <button class="btn-primary" :disabled="fixBusy || !canService"
          :title="canService ? '' : '需要 service.manage 权限'" @click="startOpen = true">
          <Icon name="play" :size="15" /> 启动 Docker 服务
        </button>
        <button class="btn-primary" :disabled="fixBusy || !canJoin"
          :title="canJoin ? '' : '需要 container.manage 权限'" @click="joinOpen = true">
          <Icon name="docker" :size="15" /> 把面板用户加入 docker 组
        </button>
        <button class="btn-ghost" :disabled="fixBusy || !canService" @click="restartOpen = true">
          <Icon name="restart" :size="15" /> 重启面板
        </button>
        <p v-if="fixError" class="err" role="alert">{{ fixError }}</p>
      </div>

      <!-- 安装就地进度卡（2026-10-30）：提交后下载/安装全程反馈，不再"界面长时间无动静像掉线"。
           百分比来自后端 apt 输出行数分档（10/30/55/75/90，见 installProgress.ts 刻度说明），
           ETA 只在 percent>=10 后显示且永远带「约」。失败/停滞给重试（幂等键保证运行中
           重复提交返回同一任务）与任务页入口；完成后自动收尾直接进入容器管理页。 -->
      <div v-if="installPhase !== 'idle'" class="install-prog"
        :class="{ failed: installPhase === 'failed', done: installPhase === 'done' }">
        <div class="ip-head">
          <span class="ip-title">
            <Icon name="download" :size="14" />
            {{ installPhase === 'done' ? 'Docker 安装完成'
              : installPhase === 'failed' ? 'Docker 安装失败'
              : installPhase === 'submitting' ? '正在提交安装任务…'
              : `Docker ${installStage}` }}
          </span>
          <span class="ip-meta">已用 {{ fmtElapsed(installElapsed) }}<template v-if="installPhase === 'running'"> · {{ installEta }}</template></span>
        </div>
        <div class="ip-bar"><i :class="installPhase === 'failed' ? 'bad' : installStalled ? 'warn' : 'ok'"
          :style="{ width: installPct + '%' }" /></div>
        <code v-if="installMsg" class="ip-msg">{{ installMsg }}</code>

        <p v-if="installPhase === 'running' && installStalled" class="ip-warn">
          超过 90 秒没有任何进度输出：可能是网络卡住或软件源变慢。可到「任务」页查看完整日志，或重试安装。
        </p>
        <p v-if="installPhase === 'running' && !canTrackTask" class="ip-warn">
          当前账号无「任务查看」权限，无法实时展示进度；请管理员到「任务」页关注该任务状态。
        </p>
        <p v-if="installPhase === 'failed'" class="ip-warn">
          安装失败（最后一行输出见上）。到「任务」页查看完整日志定位原因后重试。
        </p>
        <p v-if="installPhase === 'done' && finalizeBusy" class="ip-ok">
          正在启用容器管理…
        </p>
        <p v-if="installPhase === 'done' && !finalizeBusy && finalizeError" class="ip-warn">
          {{ finalizeError }}
        </p>
        <div v-if="installPhase === 'failed' || (installPhase === 'running' && installStalled)" class="ip-actions">
          <button class="btn-ghost btn-sm" type="button" :disabled="installBusy" @click="doInstall">
            <Icon name="restart" :size="14" /> 重试安装
          </button>
          <RouterLink v-if="canTrackTask" class="btn-ghost btn-sm ip-link" to="/cron/tasks">到「任务」页查看日志</RouterLink>
        </div>
      </div>

      <p v-if="installError" class="err" role="alert">{{ installError }}</p>
    </div>

    <template v-else>

      <!-- 「?」与页签同排靠右：页签是本页的导航，帮助入口跟着它走，不再单独占一行
           （原 .tools-row 里只剩这一个按钮，白占一行高度）。 -->
      <div class="tabs-wrap">
        <div class="tabs-slot"><TabBar :tabs="tabs" :model-value="tab" @change="switchTab" /></div>
        <span class="spacer" />
        <HelpBtn title="容器说明" aria-label="容器说明" :expanded="helpOpen" @click="helpOpen = true" />
      </div>



      <!-- ── 镜像 / 资源两个 Tab 已拆成子组件（自持数据与轮询）──
           独立于下面的 v-if 链：它们不以各自的数组长度为条件，0 数据时也要能看到
           「常用镜像」入口与空态说明。 -->
      <ContainersTab v-if="tab === 'containers'" :active="tab === 'containers'"
        :can-manage="canManage" :can-view-logs="canViewLogs" :supported="supported"
        :can-exec="canExec" />
      <ImagesTab v-if="tab === 'images'" :active="tab === 'images'" :can-manage="canManage" />
      <StatsTab v-if="tab === 'stats'" :active="tab === 'stats'" />
      <NetworksTab v-if="tab === 'networks'" :active="tab === 'networks'" />
      <VolumesTab v-if="tab === 'volumes'" :active="tab === 'volumes'" />
      <ComposeTab v-if="tab === 'compose'" :active="tab === 'compose'"
        :can-manage="canManage" :supported="supported" />









    </template>

    <!-- 完整说明收进帮助抽屉（A6）：页面流里不再铺长文；「?」与页签同排靠右 -->
    <HelpDrawer :open="helpOpen" title="容器说明" @close="helpOpen = false">
      <p>在这里管理容器、镜像、网络和 Compose 项目。查看类操作只需「查看」权限，启停、创建等写操作需要「管理」权限。</p>
      <h4>容器</h4>
      <p>可列举、创建、启停、重启和删除容器，并添加备注。创建时<b>默认不启动</b>，不开放特权模式，敏感宿主目录挂载会被拒绝，需手输确认词。<b>删除不会强制</b>：运行中的容器要先停止才能删除。</p>
      <p>每行「日志」可看最近的只读输出快照（不实时跟随，可用「自动刷新」轮询）。「编辑」可改 CPU、内存上限和重启策略，<b>不会重启容器</b>，留空表示不改该项。<b>镜像、端口映射、环境变量、卷挂载和启动命令创建后无法修改，把限额改回「不限」也做不到</b>——这些都要删掉容器重建。</p>
      <p>「资源」页展示 CPU / 内存 / 网络 / 磁盘 IO 等用量，为一次性快照，默认每 3 秒刷新，可手动关闭或立即刷新。</p>
      <h4>镜像</h4>
      <p>可按「仓库:标签」拉取镜像；拉取失败通常是服务器连不上镜像源。页面下方有一份<b>常用镜像清单</b>，点「拉取」会预填名称、标签请在弹窗里确认（清单不联网校验，标签以弹窗为准）。删除镜像时，被容器引用的会被拒绝，请先删掉相关容器；删后如需再用须重新拉取。</p>
      <h4>网络与卷</h4>
      <p>这两页是只读清单，变化少、不自动刷新，需要时手动点「刷新」。卷的「挂载路径」是数据在磁盘上的实际位置，可用于排查占用。<b>面板不提供创建 / 删除网络和卷</b>——删卷会连同数据一起丢失，需要请用命令行操作。</p>
      <h4>Compose 项目</h4>
      <p>项目清单含已停止的项目，同样需要手动刷新。可执行 {{ COMPOSE_ACTIONS_TEXT }} 以及「停止并清理」（需手输项目名）。<b>清理不会删除命名卷</b>，容器内的数据仍然保留。暂不提供项目级日志。</p>
    </HelpDrawer>


    <!-- 诊断分支的高危确认弹窗：加入 docker 组 / 重启面板。
         Compose 的 down 弹窗（确认词=项目名）在 ComposeTab.vue 内，不在此处。 -->

    <ConfirmDialog :open="joinOpen" danger title="把面板用户加入 docker 组"
      :detail="'将把面板运行用户加入 docker 组。docker 组等同 root 级权限（可借 docker 提权到宿主 root），请确认你了解风险。完成后需重启面板使新组生效。'"
      confirm-word="加入 docker 组" @confirm="joinGroup" @cancel="joinOpen = false" />

    <ConfirmDialog :open="restartOpen" danger title="重启面板"
      :detail="'将重启面板服务，使新加入的 docker 组生效。重启期间面板会短暂不可用，稍后需重新登录。'"
      confirm-word="重启面板" @confirm="restartPanel" @cancel="restartOpen = false" />




  </div>
</template>

<style scoped>
/* 拆完 6 个 Tab 后，本视图只剩「页头 + TabBar + 诊断分支 + 帮助抽屉」。
   表格列宽、筛选控件、备注单元格等样式已随模板进入各自子组件
   （scoped 不跨组件——留在父级会静默失效）。 */
.ok-note { color: var(--c-ok); font-size: var(--fs-13); margin: 0 0 12px; }
/* 诊断/引导空态：占位与已安装态内容卡（.list-fill .list-card）同口径——
   满宽 + flex:1 吃满剩余高度（scoped 属性选择器特异性盖过 .list-fill > * 的
   flex:0 0 auto），背景铺满内容区，不再「窄卡悬浮 + 整页留白」。
   卡内内容 safe 居中：内容少时垂直居中；安装进度卡出现、内容变高时退化为
   贴顶且卡内可滚（overflow-y:auto），不会被 flex 居中裁掉顶部。 */
.diag {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  margin: 0;
  padding: 34px 32px 30px;
  border: 1px solid var(--c-border);
  border-radius: var(--radius);
  background: var(--c-glass);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: safe center;
  overflow-y: auto;
  text-align: center;
}
/* 帮助「?」钉在卡右上角，不参与居中流（sm 档 28×28，角落装饰位）。 */
.diag-help { position: absolute; top: 10px; right: 10px; }
/* Docker 图标收进品牌色圆徽：空态的视觉锚点，替代原先 22px 行内小图标。 */
.diag-icon {
  width: 54px; height: 54px; margin: 0 auto 12px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 50%;
  color: var(--c-primary);
  background: color-mix(in srgb, var(--c-primary) 12%, transparent);
}
.diag h3 { margin: 0 0 8px; font-size: var(--fs-16); }
.diag-hint { color: var(--c-text-dim); font-size: var(--fs-13); line-height: 1.7; margin: 0 0 16px; }
.diag-actions { display: flex; align-items: center; justify-content: center; gap: 12px; flex-wrap: wrap; }
/* 页签与「?」同一行：中间放 .spacer（flex:1）把帮助按钮推到最右。
   .tabs-slot 是必需的——TabBar 根自带 `align-self: flex-start`，直接当 flex item
   时它会贴顶而不是与「?」居中对齐；套一层普通 flex 块就绕开了那条内部样式。 */
.tabs-wrap { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; row-gap: 8px; margin-bottom: 12px; }
.tabs-slot { display: flex; min-width: 0; }

/* ── 安装就地进度卡（2026-10-30）── */
.install-prog {
  align-self: stretch; /* 父级 .diag 是 align-items:center 的 flex 列，进度卡保持满宽 */
  margin-top: 12px; padding: 12px 14px;
  border: 1px solid var(--c-border); border-radius: var(--radius); background: var(--c-bg);
  text-align: left; /* 父级 .diag 居中文案；进度卡内是进度条/日志，保持左对齐可读 */
}
.install-prog.failed { border-color: color-mix(in srgb, var(--c-danger) 40%, transparent); }
.install-prog.done { border-color: color-mix(in srgb, var(--c-ok) 40%, transparent); }
.ip-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.ip-title { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; font-size: var(--fs-13); }
.ip-meta { font-size: var(--fs-12); color: var(--c-text-dim); font-family: var(--mono); }
.ip-bar { margin-top: 8px; height: 6px; border-radius: 999px; background: var(--c-border); overflow: hidden; }
.ip-bar > i { display: block; height: 100%; border-radius: 999px; transition: width .6s ease; }
.ip-bar > i.ok { background: var(--c-primary); }
.ip-bar > i.warn { background: var(--c-warn); }
.ip-bar > i.bad { background: var(--c-danger); }
.ip-msg { display: block; margin-top: 8px; font-family: var(--mono); font-size: var(--fs-12);
  color: var(--c-text-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ip-warn { margin: 8px 0 0; font-size: var(--fs-12-5); color: var(--c-warn); }
.ip-ok { margin: 8px 0 0; font-size: var(--fs-12-5); color: var(--c-ok); }
.ip-actions { display: flex; align-items: center; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.ip-link { text-decoration: none; display: inline-flex; align-items: center; }
</style>
