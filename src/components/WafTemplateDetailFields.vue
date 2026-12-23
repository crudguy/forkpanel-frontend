<script setup lang="ts">
/**
 * 策略模板的 WAF 细项编辑器（051）：空闲连接超时 / 方法白名单 / 路径限速。
 *
 * 单独成组件有两个原因：
 * ① WafView.vue 已贴上 `.vue ≤ 1123` 行数门禁，细项表单再塞进去必然超限；
 * ② 这三项与站点 WAF 页的同名弹窗共用同一套校验与规范化（siteWaf.ts），
 *    放在组件里能让模板弹窗与站点行编辑的口径保持一致。
 *
 * 表单对象由 useWafTemplates 持有（PATCH 全量替换，需与其它字段一起提交），
 * 这里只就地编辑传入的 `form`，不另建一份状态。
 */
import Icon from '@/components/Icon.vue'
import { WAF_METHODS, normalizeMethods } from '@/composables/siteWaf'
import type { TplForm } from '@/composables/wafTemplateModel'

const props = defineProps<{
  form: TplForm
  disabled?: boolean
}>()

/** 勾选即按固定顺序规范化：只换输入顺序不算改动，与提交口径同源。 */
function toggleMethod(m: string) {
  props.form.methods = normalizeMethods(
    props.form.methods.includes(m)
      ? props.form.methods.filter((x) => x !== m)
      : [...props.form.methods, m],
  )
}
function addUriRow() {
  props.form.uriRules.push({ prefix: '', rate_per_sec: 10, burst: 0 })
}
function delUriRow(i: number) {
  props.form.uriRules.splice(i, 1)
}
</script>

<template>
  <div class="tpl-det">
    <div class="tpl-row r2">
      <label class="blk"><span class="blk-t">空闲连接超时（秒，0 = 不覆盖）</span>
        <input v-model.number="form.connIdle" type="number" min="0" max="300" :disabled="disabled"
          aria-label="空闲连接超时秒数"
          title="超过该时长无新请求的连接会被关闭；0 = 沿用默认 75s。与限速、并发连接数正交" />
      </label>
      <div class="blk">
        <span class="blk-t">方法白名单（全不选 = 按档位默认）</span>
        <div class="tpl-methods">
          <label v-for="m in WAF_METHODS" :key="m" class="m-opt">
            <input type="checkbox" :checked="form.methods.includes(m)" :disabled="disabled"
              :aria-label="`允许 ${m} 方法`" @change="toggleMethod(m)" />
            <span class="mono">{{ m }}</span>
          </label>
        </div>
      </div>
    </div>
    <div class="tpl-row r2">
      <label class="blk"><span class="blk-t">IP 白名单</span>
        <input v-model="form.ipAllow" class="mono" placeholder="192.168.1.10, 10.0.0.0/24" spellcheck="false"
          :disabled="disabled || !!form.ipDeny.trim()"
          title="单 IP 或 CIDR（IPv4），逗号/空格分隔。非空即只放行名单内、其余拒绝" />
      </label>
      <label class="blk" :class="{ 'is-dim': !!form.ipAllow.trim() }"><span class="blk-t">IP 黑名单</span>
        <input v-model="form.ipDeny" class="mono" placeholder="1.2.3.4, 5.6.7.0/24" spellcheck="false"
          :disabled="disabled || !!form.ipAllow.trim()"
          :title="form.ipAllow.trim() ? '白名单优先：黑名单被忽略' : '单 IP 或 CIDR（IPv4），逗号/空格分隔'" />
      </label>
    </div>
    <p v-if="form.ipAllow.trim()" class="hint-note">
      <Icon name="info" :size="14" class="ic" />
      <span>已设白名单：黑名单将被忽略（只放行名单内，其余拒绝）。</span>
    </p>
    <div class="tpl-uri">
      <span class="blk-t">路径限速（可选：按 URI 前缀单独限速，与整站限速互不挤占）</span>
      <div class="ur-head">
        <span>路径前缀</span><span>限速（次/秒，1~1000）</span><span>突发桶（0~10000）</span><span />
      </div>
      <div v-for="(r, i) in form.uriRules" :key="i" class="ur-row">
        <input v-model="r.prefix" class="mono" placeholder="/api" spellcheck="false" :disabled="disabled"
          :aria-label="`第 ${i + 1} 条路径前缀`" />
        <input v-model.number="r.rate_per_sec" type="number" min="1" max="1000" :disabled="disabled"
          :aria-label="`第 ${i + 1} 条路径限速`" />
        <input v-model.number="r.burst" type="number" min="0" max="10000" :disabled="disabled"
          :aria-label="`第 ${i + 1} 条路径突发桶`" title="0 = 无突发桶" />
        <button class="btn-ghost btn-sm danger" type="button" :disabled="disabled"
          :aria-label="`删除第 ${i + 1} 条规则`" @click="delUriRow(i)">删</button>
      </div>
      <p v-if="!form.uriRules.length" class="hint-note">
        <span>未设置路径级限速：整站统一下发「CC 限速」，这里可按路径另设。</span>
      </p>
      <button class="btn-ghost btn-sm ur-add" type="button" :disabled="disabled" @click="addUriRow">
        <Icon name="plus" :size="14" /> 添加路径规则
      </button>
    </div>
  </div>
</template>

<style scoped>
/* 两列表单排布与 WafView 的 `.tpl-row` 同形：scoped 样式不跨组件，故在此复刻
   （标签等高 40px、控件贴底、窄屏单列）。改动时两处需一起看。 */
.tpl-det { display: flex; flex-direction: column; gap: 10px; }
.tpl-row { display: grid; gap: 12px 14px; margin: 0; }
.tpl-row.r2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.tpl-row > .blk { margin: 0; display: flex; flex-direction: column; }
.tpl-row .blk-t { display: block; line-height: 20px; min-height: 40px; margin-bottom: 6px; }
.tpl-row > .blk > input { margin-top: auto; }
.is-dim { opacity: .55; }
.tpl-methods { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px 10px; margin-top: 6px; }
.m-opt { display: flex; align-items: center; gap: 6px; font-size: var(--fs-13); cursor: pointer; white-space: nowrap; }
.m-opt input { width: auto; flex: none; }
.ur-head, .ur-row { display: grid; grid-template-columns: 1.4fr 1fr 1fr 46px; gap: 8px; align-items: center; }
.ur-head { font-size: var(--fs-12); color: var(--c-text-dim); margin: 8px 0 6px; }
.ur-row { margin-bottom: 6px; }
.ur-add { margin-top: 6px; align-self: flex-start; }
@media (max-width: 720px) {
  .tpl-row.r2 { grid-template-columns: minmax(0, 1fr); }
  .tpl-row .blk-t { min-height: 0; }
  .tpl-row > .blk > input { margin-top: 6px; }
  .tpl-methods { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
