<script setup lang="ts">
/**
 * 「用已有证书」字段区：三种来源（粘贴 PEM / 服务器路径 / 从证书列表选择）单选互斥，
 * 每种内部须成对（证书链 + 私钥）。
 *
 * 从 SiteFormDialog 抽出以守住单文件行数上限（与 SiteRoutesEditor 同模式）：
 * 与父级共享同一个响应式表单对象，字段编辑直接写回；目录选择器弹层仍由父级
 * 持有，这里只 emit `pick` 请求打开，`clear` 请求清掉 certId 的错误提示。
 */
import type { Cert } from '@/api/types'
import type { SiteForm } from '@/composables/siteFormModel'

defineProps<{
  form: SiteForm
  certs: Cert[]
  fieldErr?: string
  errSeq: number
}>()
const emit = defineEmits<{ pick: ['fullchain' | 'key']; clear: [] }>()
</script>

<template>
  <div class="new-ssl-existing" data-f="certId" :class="{ 'has-err': fieldErr }">
    <div class="cert-src-opts">
      <label class="chk-row">
        <input type="radio" value="paste" v-model="form.certSource" @change="emit('clear')" />
        <span>粘贴 PEM</span>
      </label>
      <label class="chk-row">
        <input type="radio" value="path" v-model="form.certSource" @change="emit('clear')" />
        <span>服务器路径</span>
      </label>
      <label class="chk-row">
        <input type="radio" value="list" v-model="form.certSource" @change="emit('clear')" />
        <span>从证书列表选择</span>
      </label>
    </div>
    <div v-if="form.certSource === 'paste'" class="cert-pem-pair">
      <label class="blk">
        证书链 PEM
        <textarea v-model="form.certPem" class="mono cert-pem" rows="5" spellcheck="false"
          placeholder="-----BEGIN CERTIFICATE-----&#10;…&#10;-----END CERTIFICATE-----"
          @input="emit('clear')" />
      </label>
      <label class="blk">
        私钥 PEM
        <textarea v-model="form.keyPem" class="mono cert-pem" rows="5" spellcheck="false"
          autocomplete="off" placeholder="-----BEGIN PRIVATE KEY-----&#10;…&#10;-----END PRIVATE KEY-----"
          @input="emit('clear')" />
      </label>
    </div>
    <div v-else-if="form.certSource === 'path'" class="cert-path-row">
      <label class="blk">
        证书链路径
        <div class="input-row">
          <input v-model="form.fullchain" @input="emit('clear')" class="mono"
            placeholder="/etc/ssl/certs/panel.fullchain.pem" />
          <button type="button" class="btn-ghost btn-sm" @click="emit('pick', 'fullchain')">浏览</button>
        </div>
      </label>
      <label class="blk">
        私钥路径
        <div class="input-row">
          <input v-model="form.key" @input="emit('clear')" class="mono"
            placeholder="/etc/ssl/private/panel.key" />
          <button type="button" class="btn-ghost btn-sm" @click="emit('pick', 'key')">浏览</button>
        </div>
      </label>
    </div>
    <label v-else class="blk">
      从证书列表选择
      <select v-model.number="form.certId" @change="emit('clear')">
        <option :value="0">请选择证书</option>
        <option v-for="c in certs" :key="c.id" :value="c.id">{{ c.domain }} · {{ c.issuer || '未知签发者' }}</option>
      </select>
    </label>
    <span v-if="fieldErr" :key="'certId' + errSeq" class="field-err">{{ fieldErr }}</span>
  </div>
</template>

<style scoped>
/* 「用已有证书」字段区样式随组件走（scoped 不会跨组件生效）。 */
.new-ssl-existing { display: grid; gap: 10px; align-items: start; margin-top: 2px; }
.new-ssl-existing .blk { margin: 0; }
.new-ssl-existing .input-row { display: flex; gap: 6px; align-items: center; }
.new-ssl-existing .input-row input { flex: 1; min-width: 0; }
.cert-src-opts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
.cert-pem-pair, .cert-path-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
.cert-pem { width: 100%; min-height: 96px; resize: vertical; font-size: var(--fs-12); line-height: 1.5; }
@media (max-width: 720px) { .cert-pem-pair, .cert-path-row { grid-template-columns: 1fr; } }
</style>
