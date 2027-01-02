<script setup lang="ts">
/**
 * 站点表单的「变更预演」结果面板（只读展示影响面）。
 *
 * 从 SiteFormDialog 抽出来的是一块**纯展示**区块：它只需要预演结果与错误文案，
 * 不参与表单、不触发请求。抽出来后 `validated=false` 的语义（「预览过」≠「语法已校验」）
 * 与预览数据同处一处，不容易被改文案时改坏。
 */
import type { SiteDryRunResult } from '@/composables/useSiteDryRun'

defineProps<{
  result: SiteDryRunResult | null
  /** 预演失败的错误文案（与结果互斥，可同时为空） */
  err: string
}>()
</script>

<template>
  <!-- 只展示影响面。validated=false 必须原样展示，不能把「预览过」说成「语法已校验」——
       那要在真实 apply 里跑 nginx -t 才知道。 -->
  <div v-if="result" id="dry-run-result" class="dry-run" role="status">
    <div class="dry-run-head">变更预演 · {{ result.name }}
      <span class="badge badge-warn">未做语法校验</span>
    </div>
    <div class="dry-run-grid">
      <div><span>目标配置</span><code>{{ result.target }}</code></div>
      <div><span>域名</span><code>{{ result.domains_before.join(', ') || '—' }} → {{ result.domains_after.join(', ') || '—' }}</code></div>
      <div><span>类型</span><code>{{ result.kind_before || '新建' }} → {{ result.kind_after }}</code></div>
      <div><span>站点根目录</span><code>{{ result.root_after }}</code></div>
    </div>
    <div class="dry-run-actions">
      <span class="badge" :class="result.actions.write_conf ? 'badge-primary' : ''">{{ result.actions.write_conf ? '将写配置' : '配置不动' }}</span>
      <span v-if="result.actions.reload_planned" class="badge badge-warn">计划 reload</span>
      <span v-if="result.actions.backup_manual" class="badge badge-info">覆盖前备份手改配置</span>
      <span v-if="result.actions.delete_stale.length" class="badge badge-danger">删除旧配置 {{ result.actions.delete_stale.join(', ') }}</span>
      <span v-if="result.actions.htpasswd_write" class="badge badge-danger">覆盖认证摘要文件</span>
      <span v-if="result.manual_skip" class="badge badge-warn">手动维护：本次不覆盖磁盘</span>
    </div>
    <ul class="dry-run-warnings">
      <li v-for="(w, i) in result.warnings" :key="i">{{ w }}</li>
    </ul>
  </div>
  <p v-if="err" id="dry-run-error" class="err-bar" role="alert">{{ err }}</p>
</template>

<style scoped>
/* 底色用信息色而非成功色——它不是「已校验通过」。 */
.dry-run { margin: 10px 0; padding: 10px 12px; border-radius: var(--radius-sm);
  border: 1px solid var(--c-border-strong); background: var(--c-surface-2); }
.dry-run-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px;
  font-size: var(--fs-13); font-weight: 600; }
.dry-run-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 12px; }
.dry-run-grid > div { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dry-run-grid span { font-size: var(--fs-12); color: var(--c-text-dim); }
.dry-run-grid code { font-size: var(--fs-12); overflow-wrap: anywhere; }
.dry-run-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.dry-run-warnings { margin: 8px 0 0; padding-left: 18px; font-size: var(--fs-12); color: var(--c-text-dim); }
@media (max-width: 720px) { .dry-run-grid { grid-template-columns: 1fr; } }
</style>
