<script setup lang="ts">
/**
 * 站点日志查看弹窗：就地展示 access/error 独立日志，不再新标签打开下载端点。
 * 读取复用 api.download（统一 401/超时/错误码处理），Blob 转文本展示；保留「下载」导出原文。
 */
import { ref, watch } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useModal } from '@/composables/useModal'
import Icon from '@/components/Icon.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import type { Site } from '@/api/types'

const props = defineProps<{
  open: boolean
  site: Site | null
  kind: 'access' | 'error' | null
}>()
const emit = defineEmits<{ (e: 'close'): void }>()

const box = ref<HTMLElement | null>(null)
const { close: modalClose } = useModal(() => props.open, box, () => emit('close'))

const content = ref('')
const loading = ref(false)
const err = ref('')
let seq = 0

async function load() {
  if (!props.site || !props.kind) return
  const my = ++seq
  loading.value = true
  err.value = ''
  try {
    const blob = await api.download(API.sites.logDownload(props.site.id, props.kind))
    if (my === seq) content.value = await blob.text()
  } catch (e) {
    if (my === seq) { content.value = ''; err.value = errorText(e) }
  } finally {
    if (my === seq) loading.value = false
  }
}

watch([() => props.open, () => props.site?.id, () => props.kind], ([open]) => {
  if (open) void load()
})
</script>

<template>
  <Teleport to="body">
  <div v-if="open" class="mask" @click.self="modalClose">
    <div ref="box" class="modal wide site-log-modal" role="dialog" aria-modal="true"
      :aria-label="`${kind === 'error' ? '错误' : '访问'}日志`">
      <div class="modal-head">
        <h3 class="modal-title">{{ kind === 'error' ? '错误日志' : '访问日志' }}<span v-if="site" class="site-name mono">{{ site.name }}</span></h3>
        <button class="modal-close" type="button" aria-label="关闭" @click="modalClose"><Icon name="close" :size="16" /></button>
      </div>
      <div class="sec-head log-bar">
        <span class="log-kind">{{ kind === 'error' ? 'error.log' : 'access.log' }}</span>
        <span class="spacer" />
        <RefreshBtn :disabled="loading" sm @click="load" />
        <a v-if="site && kind" class="btn-ghost btn-sm" :href="API.sites.logDownload(site.id, kind)" download><Icon name="download" :size="13" /> 下载</a>
      </div>
      <p v-if="err" class="err" role="alert">{{ err }}</p>
      <pre v-else-if="loading" class="skeleton log-skeleton" />
      <pre v-else-if="content" class="out">{{ content }}</pre>
      <p v-else class="empty-inline">暂无日志内容</p>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
.modal.wide.site-log-modal { width: min(820px, 94vw); }
.site-name { margin-left: 8px; font-size: var(--fs-14); font-weight: 500; color: var(--c-text-dim); }
.log-bar { margin-bottom: 10px; }
.log-kind { font-size: var(--fs-12); color: var(--c-text-dim); }
.log-skeleton { height: 260px; margin: 0; }
.out {
  margin: 0; padding: 12px 14px; background: var(--c-bg); border: 1px solid var(--c-border);
  border-radius: var(--radius-sm); font-family: var(--mono); font-size: var(--fs-12-5);
  line-height: 1.6; white-space: pre-wrap; word-break: break-all;
  height: 58vh; overflow: auto;
}
</style>
