<script setup lang="ts">
/**
 * DNS 提供商凭据管理（P2-10 dns-01 的前提）。
 *
 * # 为什么单独成一个组件
 * 它是「配置」而不是「签发」——凭据配一次、签发用很多次。塞进签发弹窗会让
 * 每次申请证书都要重看一遍 Token 表单；而它又必须在证书页可达（用户配完就想
 * 立刻试签发）。所以做成证书页里的一个可折叠区块，自带增删改查。
 *
 * # 三条必须守住的界面纪律
 * 1. **永远不回填明文**：接口只给掩码。编辑表单的 token 输入框留空 = 保持原值，
 *    这条必须写在 placeholder 里，否则用户会以为空着会把凭据清掉。
 * 2. **解不开的凭据不能用来签发**，但仍要显示出来并引导重填——直接藏掉会让用户
 *    困惑「我明明配过」。
 * 3. **状态徽章用 badge-* 药丸**，不用 `.ok/.warn/.err` 文字色工具类（那是灰底彩字，
 *    不是药丸，全站已统一为药丸）。
 */
import { ref, computed, onMounted } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import type { DnsCred } from '@/api/types'
import { toast, toastError } from '@/composables/useToast'
import {
  DNS_PROVIDERS, providerLabel, credBadge, credCheckText, validateCredInput,
  stripErrorWrappers,
} from '@/composables/dnsCred'
import Icon from '@/components/Icon.vue'
import HintTip from '@/components/HintTip.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'

const props = defineProps<{
  /** 是否有 `ssl.manage` 权限（无权限时全部动作置灰，但**列表照常展示**） */
  canManage: boolean
}>()
const emit = defineEmits<{ changed: [] }>()

const creds = ref<DnsCred[]>([])
const loading = ref(false)
const err = ref('')
/** 展开状态：默认收起（凭据是配置项，不是高频操作） */
const open = ref(false)
/** 编辑中的 provider（空串 = 表单关闭） */
const editing = ref('')
const formLabel = ref('')
const formSecret = ref('')
const formZone = ref('')
const formErr = ref('')
/** 字段级校验错误：归属到具体输入框，不再堆在表单顶部。 */
const fieldErr = ref('')
const busyProv = ref('')
/** 删除凭据的二次确认目标与就地错误（删除后依赖该凭据的 dns-01 签发/续期会失败） */
const removeTarget = ref<DnsCred | null>(null)
const removeErr = ref('')

const hasAny = computed(() => creds.value.length > 0)

async function load() {
  loading.value = true; err.value = ''
  try {
    const r = await api.get<{ items: DnsCred[] }>(API.dns.creds())
    creds.value = r?.items ?? []
  } catch (e) {
    // 失败要如实显示：凭据列表拉不到时，若静默成空数组，用户会以为"被清空了"
    err.value = errorText(e)
    creds.value = []
  } finally { loading.value = false }
}

function startAdd() {
  editing.value = DNS_PROVIDERS[0]
  formLabel.value = ''; formSecret.value = ''; formZone.value = ''; formErr.value = ''; fieldErr.value = ''
}

function startEdit(c: DnsCred) {
  editing.value = c.provider
  formLabel.value = c.label
  // 不回填 token：接口只给掩码，回填掩码会让用户以为那是真 token
  formSecret.value = ''
  formZone.value = c.zone_hint
  formErr.value = ''; fieldErr.value = ''
}

function cancelEdit() {
  editing.value = ''; formErr.value = ''; fieldErr.value = ''
}

/** 当前编辑的是"新增"还是"更新"——决定 secret 是否必填 */
const isNew = computed(() => !creds.value.some((c) => c.provider === editing.value))

async function save() {
  const v = validateCredInput(editing.value, formSecret.value, isNew.value)
  // 校验错误就近显示在 API Token 输入框下；formErr 只留给服务端 / 整段错误。
  if (v) { fieldErr.value = v; return }
  fieldErr.value = ''
  busyProv.value = editing.value; formErr.value = ''
  try {
    await api.put(API.dns.creds(), {
      provider: editing.value,
      label: formLabel.value.trim(),
      // 留空 = 保持原值（后端按此语义处理）；不要传掩码
      secret: formSecret.value.trim(),
      zone_hint: formZone.value.trim(),
    })
    toast(`已保存 ${providerLabel(editing.value)} 凭据`)
    editing.value = ''
    await load()
    emit('changed')
  } catch (e) {
    // 后端 Validation 的 Display 会带 `invalid input: field:` 前缀，provider 侧
    // 还会再包一层——不剥的话用户看到三重前缀、真正原因埋到最后。
    formErr.value = stripErrorWrappers(errorText(e))
  } finally { busyProv.value = '' }
}

async function check(c: DnsCred) {
  busyProv.value = c.provider
  try {
    const r = await api.post<{ ok: boolean; message: string }>(API.dns.check(c.provider))
    toast(r?.ok ? `${providerLabel(c.provider)} 凭据可用` : `校验未通过：${r?.message || '原因未返回'}`,
      r?.ok ? 'ok' : 'err')
    await load()
  } catch (e) {
    toastError(e)
  } finally { busyProv.value = '' }
}

function askRemove(c: DnsCred) {
  removeErr.value = ''
  removeTarget.value = c
}
function cancelRemove() {
  removeErr.value = ''
  removeTarget.value = null
}
async function remove(c: DnsCred) {
  busyProv.value = c.provider; removeErr.value = ''
  try {
    await api.del(API.dns.cred(c.provider))
    toast(`已删除 ${providerLabel(c.provider)} 凭据`)
    removeTarget.value = null
    await load()
    emit('changed')
  } catch (e) {
    // 失败留在确认框内显示；页面级 toast 会被遮罩盖住且一闪而过
    removeErr.value = stripErrorWrappers(errorText(e))
  } finally { busyProv.value = '' }
}
function doRemove() {
  if (removeTarget.value) void remove(removeTarget.value)
}

onMounted(load)

/** 让父级能主动刷新（例如签发失败后回来重看凭据状态） */
defineExpose({ reload: load })
</script>

<template>
  <section class="dns-creds">
    <header class="dc-head">
      <button class="dc-toggle" type="button" :aria-expanded="open" @click="open = !open">
        <!-- chevron 默认朝右；展开时靠 CSS 转 90°，与 SideNav 同一套约定 -->
        <Icon name="chevron" :size="14" :class="['dc-chev', { on: open }]" />
        <b>DNS 凭据</b>
        <span v-if="hasAny" class="dc-count">{{ creds.length }}</span>
      </button>
      <!-- 括注收进气泡。HintTip 的根节点是 button，不能嵌进上面的 .dc-toggle 按钮里
           （button 套 button 是无效 HTML，且点气泡会连带触发折叠），
           故挂在 header 层、紧贴标题按钮。 -->
      <HintTip text="dns-01 签发的前提，配置一次即可复用" label="DNS 凭据说明" />
    </header>

    <div v-if="open" class="dc-body">
      <p v-if="err" class="err-bar" role="alert">
        <Icon name="alert" :size="15" class="ic" /><span>{{ err }}</span>
      </p>

      <div v-if="loading" class="dim dc-empty">加载中…</div>
      <!-- 空态：说清"为什么需要它"而不是只写"暂无数据" -->
      <div v-else-if="!creds.length && !editing" class="dc-empty empty-inline">
        <span>
          尚未配置任何 DNS 凭据。使用 <b>dns-01</b> 签发证书（不要求本机 80 端口可达）需要先在这里添加
          DNS 提供商的 API Token。
        </span>
      </div>

      <table v-if="creds.length" class="dc-table">
        <thead>
          <tr>
            <th style="width: 130px">提供商</th>
            <th style="width: 140px">备注</th>
            <th style="width: 200px">Token</th>
            <th style="width: 190px">状态</th>
            <th class="col-actions">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in creds" :key="c.provider">
            <td><b>{{ providerLabel(c.provider) }}</b></td>
            <td>{{ c.label || '—' }}</td>
            <td class="dc-mask"><code>{{ c.secret_masked }}</code></td>
            <td>
              <span :class="['badge', `badge-${credBadge(c)}`]">{{ credCheckText(c) }}</span>
            </td>
            <td class="col-actions">
              <button class="btn-sm" :disabled="!canManage || busyProv === c.provider" aria-label="校验凭据" @click="check(c)">
                <Icon name="check" :size="13" /><span class="tool-label">校验</span></button>
              <button class="btn-sm" :disabled="!canManage" aria-label="编辑凭据" @click="startEdit(c)">
                <Icon name="edit" :size="13" /><span class="tool-label">编辑</span></button>
              <button class="btn-sm btn-danger" :disabled="!canManage || busyProv === c.provider" aria-label="删除凭据" @click="askRemove(c)">
                <Icon name="trash" :size="13" /><span class="tool-label">删除</span></button>
            </td>
          </tr>
        </tbody>
      </table>

      <!-- 表单：编辑中才显示。用 .blk 布局（字段名在上、控件满宽） -->
      <div v-if="editing" class="dc-form">
        <h4>{{ isNew ? '添加 DNS 凭据' : `编辑 ${providerLabel(editing)} 凭据` }}</h4>
        <!-- 仅服务端 / 归属不到输入框的错误走整段条；字段校验见 API Token 下方。 -->
        <p v-if="formErr" class="err-bar" role="alert">
          <Icon name="alert" :size="15" class="ic" /><span>{{ formErr }}</span>
        </p>
        <label class="blk" :class="{ 'has-err': !!fieldErr }">
          API Token
          <input v-model="formSecret" type="password" autocomplete="new-password"
            :placeholder="isNew ? '粘贴 Cloudflare API Token' : '留空 = 保持原有 Token 不变'" />
          <span v-if="fieldErr" class="field-err" role="alert">{{ fieldErr }}</span>
        </label>
        <!-- 两个短字段并成一行；Token 仍整行（它是唯一要粘长串的字段） -->
        <div class="dc-row">
          <label class="blk">
            备注名（可选）
            <input v-model="formLabel" type="text" placeholder="例如：主账号" />
          </label>
          <label class="blk">
            默认 zone（可选）
            <input v-model="formZone" type="text" placeholder="留空 = 按域名自动探测；填了 = 固定用该 zone" />
          </label>
        </div>
        <div class="modal-actions">
          <button class="btn-ghost" :disabled="!!busyProv" @click="cancelEdit">取消</button>
          <button class="btn-primary" :disabled="!canManage || !!busyProv" @click="save">保存</button>
        </div>
      </div>

      <div v-if="!editing" class="dc-foot">
        <button class="btn-ghost" :disabled="!canManage" @click="startAdd">
          <Icon name="plus" :size="14" /> 添加凭据
        </button>
      </div>
    </div>

    <ConfirmDialog
      :open="!!removeTarget" danger title="删除 DNS 凭据"
      :detail="removeTarget ? `删除 ${providerLabel(removeTarget.provider)} 凭据后，使用该提供商的 dns-01 证书签发与自动续期将无法进行，需重新配置。` : ''"
      @confirm="doRemove" @cancel="cancelRemove">
      <p v-if="removeErr" class="err-bar form-msg" role="alert">{{ removeErr }}</p>
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.dns-creds { border: 1px solid var(--c-border); border-radius: var(--radius-sm); background: var(--c-surface); }
.dc-head {
  display: flex; align-items: center; gap: 8px;
  border-bottom: 1px solid transparent;
}
/* 折叠按钮按内容宽度（气泡紧贴标题），计数徽章在按钮内靠右 */
.dc-toggle {
  display: flex; align-items: center; gap: 7px;
  padding: 10px 0 10px 13px; background: none; border: 0; cursor: pointer;
  font-size: var(--fs-13); color: var(--c-text); font-family: inherit; text-align: left;
}
.dc-count {
  margin-left: auto; padding: 0 7px; border-radius: 999px; font-size: var(--fs-12);
  background: var(--c-primary-soft); color: var(--c-primary);
}
.dc-chev { transition: transform 0.15s; color: var(--c-text-dim); }
.dc-chev.on { transform: rotate(90deg); }
.dc-body { padding: 0 13px 13px; }
.dc-empty { padding: 12px 0; line-height: 1.6; }
.dc-table { width: 100%; margin: 8px 0 10px; }
.dc-mask code { font-size: var(--fs-12); color: var(--c-text-dim); }
.dc-form { margin-top: 10px; padding: 12px; border: 1px solid var(--c-border); border-radius: var(--radius-xs); }
.dc-form h4 { margin: 0 0 10px; font-size: var(--fs-13); }
/* 字段块：字段名在上、控件满宽。本区块在**页面里**（不是弹窗），main.css 的
   `.modal .blk` 打不到它——此前满宽只是 inline 排版碰巧的结果（input 是
   width:100% 的行内块，放不下就换行）。显式定义后间距才可控。
   与 `.row > label` / 顶栏控件的 .blk 同口径：flex 竖排 + 6px。 */
.dc-form .blk {
  display: flex; flex-direction: column; gap: 6px;
  margin: 0 0 12px; font-size: var(--fs-13); color: var(--c-text-dim);
}
/* flex 的 gap 已给 6px，字段错误不再叠一个 margin-top（会变成 10px） */
.dc-form .blk > .field-err { margin-top: 0; }
/* 备注名 / 默认 zone 都是短文本，各占一整行会拉出整行空框：并成一行两列。
   Token 不并——它是最长的一项，也是唯一需要粘长串的字段。 */
.dc-form .dc-row {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 14px; margin: 0 0 12px;
}
.dc-form .dc-row > .blk { margin-bottom: 0; }
@media (max-width: 720px) {
  .dc-form .dc-row { grid-template-columns: minmax(0, 1fr); }
}
.dc-foot { padding-top: 4px; }
</style>
