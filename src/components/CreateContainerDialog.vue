<script setup lang="ts">
/**
 * 创建容器对话框：包装后端 `POST /api/v1/containers`（`docker create`，默认不启动）。
 *
 * 安全边界（与后端一致，刻意收敛，不做 docker run 的完整能力）：
 * ① 二次确认词 `confirm_token` 必须**手输**精确等于「创建容器」——创建容器等价在宿主
 *    执行任意代码，不允许随手点 OK 就开。
 * ② 不放「特权模式」开关：后端对 `privileged=true` 直接拒绝，前端干脆不提供该入口，
 *    避免用户误开宿主级提权。
 * ③ 卷挂载为自由文本 `src:dst[:ro]`，但**敏感宿主挂载**（如 `/`、docker.sock）会被后端
 *    拒绝（400）；这里只给格式提示，不做前端白名单（白名单在后端，前端校验不可作数）。
 * ④ 端口/环境变量/命令均为"每行一条"的多行输入，提交时按行解析成数组，空行丢弃。
 *
 * 复用 InstallPackageDialog 的弹窗骨架（.mask > .modal.stack）与 useModal 可访问性
 * （Esc 关闭 / Tab 焦点陷阱 / 打开聚焦 / 离场动画 + 焦点返还），保持全站弹窗一致。
 */
import { ref, watch, computed } from 'vue'
import { useModal } from '@/composables/useModal'
import { memError } from '@/components/containers/limitsForm'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'

/** 提交给父组件的载荷（已解析成后端期望的数组/可选字段；未填的可选项省略）。 */
export interface CreateContainerPayload {
  name: string
  image: string
  confirm_token: string
  cmd?: string[]
  ports?: string[]
  env?: string[]
  volumes?: string[]
  restart?: string
  cpu_quota?: number
  mem_limit?: string
}

const props = defineProps<{
  open: boolean
  busy?: boolean
  /** 预填镜像引用（从「镜像」Tab 的「创建容器」入口传入，如 `nginx:1.27-alpine`）。 */
  presetImage?: string
}>()
const emit = defineEmits<{
  (e: 'confirm', payload: CreateContainerPayload): void
  (e: 'cancel'): void
}>()

const name = ref('')
const image = ref('')
const restart = ref('no')
const portsText = ref('')     // 每行一条 [IP:]host:container[/proto]
const envText = ref('')       // 每行一条 KEY=VALUE
const volumesText = ref('')   // 每行一条 src:dst[:ro]
const cmdText = ref('')       // 每行一个参数
const cpuQuota = ref<string>('') // 空 = 不限制
const memLimit = ref<string>('') // 空 = 不限制
const confirmToken = ref('')

const CONFIRM_WORD = '创建容器'

// 把多行文本解析成非空数组（去空格、去空行）；全空返回 undefined（不发送该字段）。
function lines(v: string): string[] | undefined {
  const arr = v.split('\n').map((s) => s.trim()).filter(Boolean)
  return arr.length ? arr : undefined
}

const confirmOk = ref(false)
watch(confirmToken, (v) => { confirmOk.value = v === CONFIRM_WORD })

// CPU 配额：留空 = 不限；填了就必须是正数，否则阻止提交并提示——
// 此前填 abc/-1 被静默当"不限"创建，用户以为限了核数，实际没有。
const cpuInvalid = computed(() => {
  const v = cpuQuota.value.trim()
  if (!v) return false
  const n = Number(v)
  return !Number.isFinite(n) || n <= 0
})

// 内存上限：复用编辑弹窗同一口径（memError，与后端 mem_limit_is_safe 一致）。
// 旧实现 canSubmit 不监听 memLimit，填 abc 也能提交、吃后端 400；两入口口径不一。
const memInvalid = computed(() => !!memError(memLimit.value))

// 表单是否可提交：必填项齐全 + 确认词精确匹配 + CPU/内存配额合法。后端仍会再校验一次。
const canSubmit = ref(false)
watch(
  () => [name.value, image.value, confirmToken.value, cpuQuota.value, memLimit.value],
  () => { canSubmit.value = !!name.value.trim() && !!image.value.trim() && confirmToken.value === CONFIRM_WORD && !cpuInvalid.value && !memInvalid.value },
  { immediate: true },
)

// 打开时重置——避免上一次的输入残留（尤其是确认词）；
// 从「镜像」Tab 进入时用 presetImage 预填镜像（其余字段仍清空）。
watch(() => props.open, (v) => {
  if (v) {
    name.value = ''; image.value = props.presetImage ?? ''; restart.value = 'no'
    portsText.value = ''; envText.value = ''; volumesText.value = ''
    cmdText.value = ''; cpuQuota.value = ''; memLimit.value = ''
    confirmToken.value = ''; confirmOk.value = false; canSubmit.value = false
  }
})

function confirm() {
  if (!canSubmit.value || cpuInvalid.value || memInvalid.value || props.busy) return
  const payload: CreateContainerPayload = {
    name: name.value.trim(),
    image: image.value.trim(),
    confirm_token: CONFIRM_WORD,
    restart: restart.value,
  }
  const cmd = lines(cmdText.value)
  const ports = lines(portsText.value)
  const env = lines(envText.value)
  const volumes = lines(volumesText.value)
  if (cmd) payload.cmd = cmd
  if (ports) payload.ports = ports
  if (env) payload.env = env
  if (volumes) payload.volumes = volumes
  if (cpuQuota.value.trim()) {
    const n = Number(cpuQuota.value)
    if (!Number.isNaN(n) && n > 0) payload.cpu_quota = n
  }
  if (memLimit.value.trim()) payload.mem_limit = memLimit.value.trim()
  emit('confirm', payload)
}
function cancel() { emit('cancel') }

// Esc 关闭 + Tab 焦点陷阱 + 打开时聚焦（与 ConfirmDialog / InstallPackageDialog 同一套基线）。
const box = ref<HTMLElement | null>(null)
const { close: modalClose } = useModal(() => props.open, box, cancel)
</script>

<template>
  <Teleport to="body">
  <div v-if="open" class="mask" @click.self="modalClose">
    <div ref="box" class="modal stack dlg-form" role="dialog" aria-modal="true" aria-label="创建容器">
      <div class="modal-head">
        <h3 class="modal-title">
          创建容器
          <!-- 顶部整段说明收进标题旁的宽气泡：气泡支持 <code>/<b>，逐字保留原文。
               「等同在宿主机执行代码 / 须手输确认词」由确认词字段自身的 hint 承担，
               两处都说等于让用户在同一个弹窗里读两遍同一句安全提示。 -->
          <HintTip wide label="创建容器说明">
            <p>等价于 <code>docker create</code>：<b>创建后不会自动启动</b>，需在列表中点「启动」。</p>
          </HintTip>
        </h3>
        <button class="modal-close" type="button" aria-label="关闭" @click="modalClose">
          <Icon name="close" :size="16" />
        </button>
      </div>

      <div class="fields">
        <label class="req">
          <span>名称</span>
          <input v-model="name" type="text" placeholder="如 my-nginx" autocomplete="off" />
        </label>
        <label class="req">
          <span>镜像</span>
          <input v-model="image" type="text" placeholder="如 nginx:1.27-alpine" autocomplete="off" />
        </label>

        <label>
          <span>重启策略</span>
          <select v-model="restart">
            <option value="no">no（默认，不自动重启）</option>
            <option value="on-failure">on-failure（非 0 退出时重启）</option>
            <option value="always">always（始终重启）</option>
            <option value="unless-stopped">unless-stopped（除非手动停止）</option>
          </select>
        </label>

        <label>
          <!-- 括注与原有 HintTip 合并进同一个气泡（不新增第二个） -->
          <span>端口映射<HintTip
            text="每行一条 [IP:]host:container[/proto]。省略 IP 时监听所有地址；只想本机访问（再由反代转发）就写 127.0.0.1:8080:80。"
            label="端口映射说明" /></span>
          <textarea v-model="portsText" rows="2" placeholder="8080:80&#10;127.0.0.1:8000:80" spellcheck="false" />
        </label>

        <label>
          <span>环境变量<HintTip text="每行一条 KEY=VALUE" label="环境变量说明" /></span>
          <textarea v-model="envText" rows="2" placeholder="TZ=Asia/Shanghai&#10;NGINX_PORT=80" spellcheck="false" />
        </label>

        <label>
          <span>卷挂载<HintTip text="每行一条 src:dst[:ro]" label="卷挂载说明" /></span>
          <textarea v-model="volumesText" rows="2" placeholder="/srv/data:/var/lib/data:ro" spellcheck="false" />
          <!-- 整段包进 <span>：.hint-note 是 flex，裸文本 + <code> 会被拆成多个 item 并各被压窄。 -->
          <p class="hint-note is-warn">
            <span>敏感宿主挂载（如 <code>/</code>、<code>/var/run/docker.sock</code>）会被后端拒绝；挂载宿主目录请确认用途。</span>
          </p>
        </label>

        <label>
          <span>启动命令<HintTip text="每行一个参数，覆盖镜像 ENTRYPOINT" label="启动命令说明" /></span>
          <textarea v-model="cmdText" rows="2" placeholder="nginx&#10;-g&#10;daemon off;" spellcheck="false" />
        </label>

        <!-- 资源限制：两列并排（列宽用 minmax(0,1fr)，否则 1fr 的 auto 下限在窄弹窗里会把列撑宽）。
             字段说明一律下移到共用 hint：写进 <span> 会在 ~190px 的列里折成两行，
             两列标签高度不等 → 输入框错位，看着就是「挤到一块」。 -->
        <div class="row2-wrap">
          <div class="row2">
            <label>
              <span>CPU 配额<HintTip text="核数，可带小数（1.5 = 一个半核）。留空 = 不限制。" label="CPU 配额说明" /></span>
              <input v-model="cpuQuota" type="number" min="0" step="0.1" placeholder="如 1.5" :class="{ invalid: cpuInvalid }" />
              <p v-if="cpuInvalid" class="hint err-tip">CPU 配额须大于 0，留空则不限。</p>
            </label>
            <label>
              <span>内存上限<HintTip text="支持 k / m / g 后缀（如 512m）。留空 = 不限制。" label="内存上限说明" /></span>
              <input v-model="memLimit" type="text" placeholder="如 512m" autocomplete="off" :class="{ invalid: memInvalid }" />
              <p v-if="memInvalid" class="hint err-tip">{{ memError(memLimit) }}</p>
            </label>
          </div>
        </div>

        <label class="req confirm">
          <span>确认词<HintTip text="手输「创建容器」以确认你了解这是在宿主机创建进程。" label="确认词说明" /></span>
          <input v-model="confirmToken" type="text" placeholder="请输入：创建容器" autocomplete="off" :class="{ ok: confirmOk }" />
          <p v-if="confirmToken && !confirmOk" class="hint err-tip">确认词须精确为「创建容器」（不含多余空格）。</p>
        </label>
      </div>

      <div class="modal-foot">
        <div class="modal-actions">
          <button class="btn-ghost" type="button" :disabled="busy" @click="modalClose">取消</button>
          <button class="btn-primary" type="button" :disabled="!canSubmit || busy" @click="confirm">
            {{ busy ? '创建中…' : '创建容器' }}
          </button>
        </div>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
/* 表单骨架（label / 输入框 / 必填星号 / 焦点态）统一取 styles/dialog-form.css，
   根节点已挂 .dlg-form；以下只补本弹窗特有的表单布局。 */
.fields { display: flex; flex-direction: column; gap: 14px; }
/* 窄弹窗（.modal 内容宽 392px）里两列各约 190px：列宽必须写 minmax(0,1fr)，
   裸 1fr 的下限是 auto，输入框的固有宽度会把列撑出容器；align-items:start
   让两列各自按内容高度排列，标签行数不同时输入框也不互相推挤。 */
.row2-wrap { display: flex; flex-direction: column; gap: 6px; }
.row2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; align-items: start; }
.confirm input.ok { border-color: var(--c-ok); box-shadow: 0 0 0 3px var(--c-ok-soft); }
.code, code { font-family: var(--mono); font-size: var(--fs-12); }
.hint { margin: 0; font-size: var(--fs-12); color: var(--c-text-dim); }
.err-tip { color: var(--c-danger); }
input.invalid { border-color: var(--c-danger); }
.hint-note { margin: 2px 0 0; }
/* 在弹窗里说明性引用 code 用静音色底，避免与输入框混淆 */

</style>
