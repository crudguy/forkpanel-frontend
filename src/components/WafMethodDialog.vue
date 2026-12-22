<script setup lang="ts">
/**
 * 方法白名单弹窗（WAF 第一波⑦，050）。
 *
 * 从 WafView 抽出的独立弹窗：逐站勾选允许的 HTTP 方法，只改草稿，
 * 随站点行「应用」下发。基础档 / 严格档都可配置；全不选 = 清空
 * （严格档回到默认 7 种方法，基础档不限制方法）。
 *
 * 弹窗行为统一走 useModal：Esc 关闭 + Tab 焦点陷阱 + 关闭后焦点返还。
 * 注意此组件放在宿主浮层之外由 `v-if`/`open` 控制显隐，内部 Teleport 到 body。
 */
import { ref, watch } from 'vue'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import { useModal } from '@/composables/useModal'
import { WAF_METHODS, normalizeMethods } from '@/composables/siteWaf'

const props = defineProps<{
  open: boolean
  siteName: string
  /** 打开时回显的已选方法（内部会再规范化一次） */
  selected: readonly string[]
}>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'save', methods: string[]): void
}>()

const sel = ref<string[]>([])
watch(() => props.open, (v) => {
  if (v) sel.value = normalizeMethods(props.selected)
}, { immediate: true })

const box = ref<HTMLElement | null>(null)
const { close } = useModal(() => props.open, box, () => emit('close'))

function toggle(m: string) {
  const next = sel.value.includes(m) ? sel.value.filter(x => x !== m) : [...sel.value, m]
  sel.value = normalizeMethods(next)
}
function save() {
  emit('save', normalizeMethods(sel.value))
}
</script>

<template>
  <Teleport to="body">
  <div v-if="open" class="mask" @click.self="close">
    <div ref="box" class="modal" role="dialog" aria-modal="true">
      <div class="modal-head">
        <h3 class="modal-title">
          方法白名单 · {{ siteName }}
          <HintTip wide label="方法白名单说明">
            <p>勾选允许的 HTTP 方法，其余方法请求返回 405。基础档与严格档都可配置；全不选表示清空（严格档回到默认 7 种方法，基础档不限制方法）。此处仅改草稿，点「保存」后还需在站点行点「应用」才会下发。</p>
          </HintTip>
        </h3>
        <button class="modal-close" type="button" aria-label="关闭" @click="close">
          <Icon name="close" :size="16" />
        </button>
      </div>
      <div class="m-grid">
        <label v-for="m in WAF_METHODS" :key="m" class="m-opt">
          <input type="checkbox" :checked="sel.includes(m)" :aria-label="`允许 ${m} 方法`"
            @change="toggle(m)" />
          <span class="mono">{{ m }}</span>
        </label>
      </div>
      <p v-if="!sel.length" class="hint-note"><span>未选择任何方法：严格档使用默认 7 种常用方法，基础档不限制方法。</span></p>
      <div class="modal-foot">
        <div class="modal-actions">
          <button class="btn-ghost" @click="close">取消</button>
          <button class="btn-primary" @click="save">保存草稿</button>
        </div>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
/* 7 个方法复选按 4 列排，窄屏自动折行 */
.m-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px 12px; margin: 12px 0 6px; }
.m-opt { display: flex; align-items: center; gap: 6px; font-size: var(--fs-13); cursor: pointer; white-space: nowrap; }
.m-opt input { width: auto; flex: none; }
</style>
