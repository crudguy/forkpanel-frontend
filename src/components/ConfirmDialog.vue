<script setup lang="ts">
/**
 * 危险操作确认框。
 *
 * 刻意的设计：需要用户**输入确认词**才能提交（用于删站、封端口、恢复数据这类
 * 不可逆操作）。单纯点"确定"挡不住误触——人在批量清理时手速远快于思考。
 */
import { ref, computed, watch, onUnmounted } from 'vue'
import { useModal } from '@/composables/useModal'
import Icon from '@/components/Icon.vue'

const props = defineProps<{
  open: boolean
  title: string
  detail?: string
  /** 要求输入该词才能确认；留空则只需点击 */
  confirmWord?: string
  danger?: boolean
  /**
   * 把「说明正文 + 扩展内容」框进同一个边框里。
   * 默认保持全站既有版式（正文无框、扩展内容单独有框）；像「删除容器」这种
   * 正文里含风险后果、下方还有强制删除勾选框的场景，两个块必须视觉上属于同一组，
   * 否则用户看到的是「边框只框住了勾选项，没框住说明」。
   */
  boxedDetail?: boolean
  /**
   * 二级浮层（`.mask.level-2`，z-index 60）：**当确认框叠在另一个已打开的弹窗之上时必传**。
   *
   * 默认的 `.mask` 是 z-index 50，与一级弹窗同级——同时存在时谁在上面完全取决于
   * DOM 顺序（碰运气）。本项目踩过：证书区在「编辑站点」弹窗内，确认框若仍是 50，
   * 顺序一变就会被主弹窗盖住，表现为「点了删除没反应」。层级总表见 main.css。
   */
  level2?: boolean
}>()
const emit = defineEmits<{ (e: 'confirm'): void; (e: 'cancel'): void }>()

const typed = ref('')
const ok = computed(() =>
  props.confirmWord ? typed.value.trim() === props.confirmWord : true
)

// 提交去抖（危险操作防双击）：无确认词时 ok 恒 true，父级若不传 busy，连点两次
// 会下发两次请求（启停防火墙/删任务/删计划等）。这里在组件内自锁，不依赖 29 个
// 调用方各自传 busy——首次确认后禁用确认按钮，直到父级关闭弹窗（open→false）才解锁，
// 覆盖成功关闭 / 失败关闭 / 取消三条路径。
const submitting = ref(false)
let unlockTimer: ReturnType<typeof setTimeout> | undefined
function unlock() {
  submitting.value = false
  if (unlockTimer !== undefined) { clearTimeout(unlockTimer); unlockTimer = undefined }
}
watch(() => props.open, (v) => { if (!v) unlock() })
onUnmounted(unlock)

function confirm() {
  if (!ok.value || submitting.value) return
  submitting.value = true
  emit('confirm')
  typed.value = ''
  // 兜底：若调用方确认后既不关窗也不重试（异常留窗），2s 后解锁，避免永久锁死。
  // 正常路径是父级关窗触发上面的 watch 立即解锁；这里只是防御性兜底。
  if (unlockTimer !== undefined) clearTimeout(unlockTimer)
  unlockTimer = setTimeout(unlock, 2000)
}
function cancel() { typed.value = ''; emit('cancel') }

// Esc 关闭 + Tab 焦点陷阱 + 打开时聚焦（审计 U1）：本组件被全项目危险操作复用，
// 一处接入全部确认框受益。返回值 `close` 是**统一关闭出口**（带离场动画 + 焦点返还），
// X 按钮 / 点遮罩 / 取消按钮三条路径都必须走它。
const box = ref<HTMLElement | null>(null)
const { close } = useModal(() => props.open, box, cancel)
</script>

<template>
  <Teleport to="body">
  <div v-if="open" class="mask" :class="{ 'level-2': level2 }" @click.self="close">
    <div ref="box" class="modal stack" role="dialog" aria-modal="true">
      <div class="modal-head">
        <h3 class="modal-title" :class="{ danger }">{{ title }}</h3>
        <button class="modal-close" type="button" aria-label="关闭" @click="close">
          <Icon name="close" :size="16" />
        </button>
      </div>
      <!-- 说明正文 + 可选扩展内容。默认整组不参与布局（display:contents），
           boxedDetail 时整组套同一个边框；不复制两套模板，避免公共弹窗体积白涨。 -->
      <div v-if="detail || $slots.default" class="modal-detail-group" :class="{ boxed: boxedDetail }">
        <p v-if="detail" class="modal-lead">{{ detail }}</p>
        <div v-if="$slots.default" class="modal-extra" :class="{ 'in-box': boxedDetail }"><slot /></div>
      </div>

      <label v-if="confirmWord">
        <span>请输入 <code>{{ confirmWord }}</code> 以确认</span>
        <input v-model="typed" :placeholder="confirmWord" />
      </label>

      <div class="modal-actions">
        <button class="btn-ghost" @click="close">取消</button>
        <!-- 危险操作一律实心红 .btn-danger（此前这里手写 .primary 复刻红色，
             与 Certs 的 btn-primary danger、Databases 的 .danger-btn 三足鼎立） -->
        <button :class="danger ? 'btn-danger' : 'btn-primary'" :disabled="!ok || submitting" @click="confirm">
          {{ submitting ? '处理中…' : danger ? '确认执行' : '确定' }}
        </button>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
/* 遮罩 / 弹窗框 / 标题 / 关闭按钮 / 操作条统一取 main.css 公共类，
   此处只留本组件独有的「确认词输入框」排布。 */
label { display: flex; flex-direction: column; gap: 6px; font-size: var(--fs-13); }

/* 默认不新增布局盒子：让正文与扩展内容仍像直接子元素一样参与 .modal 的 flex 列。 */
.modal-detail-group { display: contents; }
.modal-detail-group.boxed { display: block; padding: 10px 12px; margin: 8px 0 4px; border: 1px solid var(--c-border); border-radius: var(--radius-sm); font-size: var(--fs-13); color: var(--c-text); }
.modal-detail-group.boxed .modal-lead { margin: 0; white-space: pre-line; color: var(--c-text-dim); }
.modal-detail-group.boxed .modal-extra.in-box { padding: 0; margin: 10px 0 0; border: 0; border-radius: 0; }
.modal-extra { display: flex; gap: 8px; align-items: flex-start; padding: 10px 12px; margin: 8px 0 4px; border: 1px solid var(--c-border); border-radius: var(--radius-sm); font-size: var(--fs-13); color: var(--c-text); line-height: 1.5; }
/* 调用方常把「仅出错才显示」的错误条放进默认 slot；slot 存在但内容全为 v-if=false
   时不能留下一只空边框盒子（CSS :empty 不受注释节点影响，只认真实元素/文本）。 */
.modal-extra:empty { display: none; }
.modal-extra :deep(input[type="checkbox"]) { margin-top: 2px; width: 15px; height: 15px; accent-color: var(--c-primary); }
</style>
