<script setup lang="ts">
/**
 * 文件属性弹窗（只读元数据）。
 *
 * 数据来自列表条目本身（size / mode / owner / modified），**不再回源 stat**：
 * 后端 `stat` 会过敏感黑名单，而「看属性」对受保护文件是正当的（只看元数据、
 * 不读内容）；列表数据已经足够，且不会多一个失败分支。
 *
 * 弹窗行为（Esc / Tab 陷阱 / 焦点返还）与全站一致，走 useModal。
 */
import { computed, ref } from 'vue'
import { fmtDateTime, fmtSize } from '@/api/types'
import { joinPath } from '@/composables/filePath'
import { useModal } from '@/composables/useModal'
import type { FileEntry } from '@/composables/useFileTabs'
import Icon from '@/components/Icon.vue'

const props = defineProps<{ entry: FileEntry | null; dir: string }>()
const emit = defineEmits<{ close: [] }>()

const box = ref<HTMLElement | null>(null)
const { close } = useModal(() => props.entry !== null, box, () => emit('close'))

const fullPath = computed(() => (props.entry ? joinPath(props.dir, props.entry.name) : ''))
const kindLabel = computed(() => {
  switch (props.entry?.kind) {
    case 'dir': return '文件夹'
    case 'file': return '文件'
    case 'symlink': return '符号链接'
    default: return '其他'
  }
})
</script>

<template>
  <Teleport to="body">
    <div v-if="entry" class="mask" @click.self="close">
      <div ref="box" class="modal" role="dialog" aria-modal="true" aria-label="文件属性">
        <div class="modal-head">
          <h3 class="modal-title">属性</h3>
          <button class="modal-close" type="button" aria-label="关闭" @click="close">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <dl class="props">
          <dt>名称</dt><dd>{{ entry.name }}</dd>
          <dt>位置</dt><dd class="mono">{{ dir }}</dd>
          <dt>完整路径</dt><dd class="mono">{{ fullPath }}</dd>
          <dt>类型</dt><dd>{{ kindLabel }}</dd>
          <dt>大小</dt><dd>{{ entry.kind === 'dir' ? '—' : fmtSize(entry.size) }}</dd>
          <dt>权限</dt><dd class="mono">{{ entry.mode ?? '—' }}</dd>
          <dt>属主</dt><dd>{{ entry.owner ?? '—' }}</dd>
          <dt>修改时间</dt><dd>{{ fmtDateTime(entry.modified) }}</dd>
        </dl>
        <div class="modal-foot">
          <div class="modal-actions">
            <button class="btn-primary" type="button" @click="close">关闭</button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.props {
  display: grid; grid-template-columns: 74px 1fr; gap: 8px 12px;
  margin: 0; font-size: var(--fs-13);
}
.props dt { color: var(--c-text-dim); }
.props dd { margin: 0; overflow-wrap: anywhere; }
.props dd.mono { font-family: var(--mono); }
</style>
