<script setup lang="ts">
/**
 * 文件权限的可视化勾选矩阵（所有者 / 同组 / 其他人 × 读 / 写 / 执行）。
 *
 * 与八进制输入框双向同步：勾选框负责让人看懂，输入框保留给手动输入；
 * 两者共用同一个 `ask.value` 字符串，因此提交路径与校验完全不变。
 */
import { computed } from 'vue'

const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void }>()

const ROWS = [
  { key: 'owner', label: '所有者' },
  { key: 'group', label: '同组用户' },
  { key: 'other', label: '其他人' },
] as const
const BITS = [
  { key: 'r', label: '读', value: 4 },
  { key: 'w', label: '写', value: 2 },
  { key: 'x', label: '执行', value: 1 },
] as const
const PRESETS = [
  { mode: '644', label: '文件默认' },
  { mode: '755', label: '目录 / 程序' },
  { mode: '600', label: '仅自己读写' },
  { mode: '700', label: '仅自己全权' },
] as const

/** 解析 3 位八进制为三组权限位；非法输入按全不选显示，勾选后重设为合法 3 位。 */
const octets = computed<number[]>(() => {
  const m = /^([0-7])([0-7])([0-7])$/.exec(props.modelValue.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0]
})
const valid = computed(() => /^[0-7]{3}$/.test(props.modelValue.trim()))

function has(ri: number, bit: number) {
  return (octets.value[ri] & bit) !== 0
}
function toggle(ri: number, bit: number) {
  const next = [...octets.value]
  next[ri] ^= bit
  emit('update:modelValue', next.join(''))
}
function describe(n: number) {
  if (n === 0) return '无权限'
  if (n === 7) return '读+写+执行'
  return BITS.filter((b) => (n & b.value) !== 0).map((b) => b.label).join('+')
}
const summary = computed(() =>
  ROWS.map((r, i) => `${r.label}：${describe(octets.value[i])}`).join(' · ')
)
</script>

<template>
  <div class="chmod-matrix">
    <div class="cm-grid">
      <div class="cm-row cm-head">
        <span>身份</span><span>读 (r)</span><span>写 (w)</span><span>执行 (x)</span>
      </div>
      <div v-for="(row, ri) in ROWS" :key="row.key" class="cm-row">
        <span class="cm-who">{{ row.label }}</span>
        <label v-for="b in BITS" :key="b.key" class="cm-cell">
          <input type="checkbox" :checked="has(ri, b.value)"
            :aria-label="`${row.label} ${b.label}`" @change="toggle(ri, b.value)" />
        </label>
      </div>
    </div>
    <p class="cm-summary" :class="{ 'is-invalid': !valid }">{{ summary }}</p>
    <div class="cm-presets">
      <button v-for="p in PRESETS" :key="p.mode" type="button" class="btn-ghost btn-sm"
        :class="{ on: modelValue.trim() === p.mode }" @click="emit('update:modelValue', p.mode)">
        {{ p.mode }} · {{ p.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.chmod-matrix { margin-bottom: 14px; }
.cm-grid { border: 1px solid var(--c-border); border-radius: var(--radius-sm); overflow: hidden; }
.cm-row { display: grid; grid-template-columns: 1fr repeat(3, 64px); align-items: center;
  font-size: var(--fs-13); }
.cm-row + .cm-row { border-top: 1px solid var(--c-border); }
.cm-head { background: var(--c-surface-2); color: var(--c-text-dim); font-weight: 600; }
.cm-head span, .cm-cell { text-align: center; }
.cm-head span:first-child, .cm-who { text-align: left; padding: 7px 12px; }
.cm-who { color: var(--c-text); }
.cm-cell { display: flex; justify-content: center; align-items: center; padding: 6px 0; cursor: pointer; }
.cm-cell input { width: 15px; height: 15px; accent-color: var(--c-primary); cursor: pointer; }
.cm-summary { margin: 8px 0 0; font-size: var(--fs-12); color: var(--c-text-dim); }
.cm-summary.is-invalid { color: var(--c-danger); }
.cm-presets { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; margin-top: 10px; }
.cm-presets button { text-align: center; }
.cm-presets .on { border-color: var(--c-primary); color: var(--c-primary); }
</style>
