<script setup lang="ts">
/**
 * 软件图标：优先渲染该软件的**真实官方 logo**（B），无 logo 时回退到
 * 「首字母彩色徽章」（A 兜底）。
 *
 * 为什么 logo 与兜底并存：本项目图标基线是「线性 + currentColor」，而官方 logo
 * 取自 simple-icons —— 全部 viewBox 0 0 24 24、**单 path、单色填充**，与面板图标
 * 结构兼容不冲突。只做首字母（A）识别度不足；只做 logo（B）则一旦某包换图标或
 * 下架就留空。两者结合 = 永远有东西显示 + 尽量有辨识度。
 *
 * simple-icons 未收录、走 A 兜底的 5 个包：
 *   memcached / fail2ban / ufw / valkey-server / haproxy
 *
 * 徽章底色由**包名稳定哈希**选自固定色板：同software 每次刷新颜色一致
 * （不稳定的视觉比朴素更糟），且只在无 logo 时出现，不会与品牌色打架。
 */
import { computed, onMounted, shallowRef } from 'vue'
import { loadPkgLogos, type PkgLogoTable } from '@/composables/pkgLogos'

const props = withDefaults(defineProps<{
  /** 逻辑包名（ALLOWED_PACKAGES.name） */
  name: string
  /** 展示名，用于生成首字母 */
  label?: string
  size?: number
}>(), { size: 18 })

/** 官方 logo 数据已外置到 `public/pkg-logos.json`，由 `pkgLogos.loadPkgLogos` 拉取。 */
const logos = shallowRef<PkgLogoTable>({})
onMounted(async () => {
  try {
    logos.value = await loadPkgLogos()
  } catch {
    // 拉取失败保持空表：下面走首字母彩色徽章兜底，不打断页面。
  }
})

/** 兜底徽章底色板（按包名稳定哈希选取，不用随机）。 */
const FALLBACK_COLORS = ['#475569', '#1F88C0', '#5FA04E', '#88171A', '#6B5BD2', '#0E9AA7']

function hashOf(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}

const logo = computed(() => logos.value[props.name])

/** 近黑品牌色（OpenJDK #000、Certbot #003A70、MariaDB #003545 等）在深色卡片上
 *  几乎不可见。给它们垫一块浅色小底，保留品牌色而不是把 logo 改成别的颜色。 */
const needsBackdrop = computed(() => {
  const c = logo.value?.color
  const m = c && /^#([0-9a-f]{6})$/i.exec(c)
  if (!m) return false
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.22
})

/** 兜底徽章文字：1-2 个首字母（Node.js → "N"，HAProxy → "HA"）。 */
const initials = computed(() => {
  const s = (props.label ?? props.name).replace(/[^A-Za-z0-9]/g, ' ')
  const words = s.split(/\s+/).filter(Boolean)
  if (!words.length) return props.name.slice(0, 2).toUpperCase()
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return (words[0][0] + words[1][0]).toUpperCase()
})
const fallbackColor = computed(() => FALLBACK_COLORS[hashOf(props.name) % FALLBACK_COLORS.length])
</script>

<template>
  <!-- B：有官方 logo。单 path 单色，直接填品牌色（不用 mask，也就不会吃 stroke） -->
  <svg v-if="logo" class="pkg-icon" :class="{ 'pkg-icon-dark': needsBackdrop }"
       :width="size" :height="size" viewBox="0 0 24 24"
       role="img" :aria-label="`${logo.brand} 官方标识`">
    <path :d="logo.d" :fill="logo.color" />
  </svg>
  <!-- A 兜底：首字母徽章 -->
  <span v-else class="pkg-icon pkg-icon-fb" :style="{
    width: size + 'px', height: size + 'px',
    background: fallbackColor, fontSize: Math.max(11, Math.round(size * 0.55)) + 'px',
  }" :title="`${label ?? name}（暂无官方图标）`">{{ initials }}</span>
</template>

<style scoped>
.pkg-icon { display: block; flex: none; }
/* 深色卡片上的近黑品牌色：垫浅底 + 内缩 1px，保住轮廓与品牌色。
   浅色主题下这块底几乎与卡片同色，不会多出一个突兀的方块。 */
.pkg-icon-dark {
  background: var(--c-logo-bg);
  border-radius: var(--radius-chip);
  padding: 1px;
  box-sizing: border-box;
}
/* 首字母徽章：圆角方块 + 白字。font-size 由 JS 按 size 算，容器宽高由 JS 内联，
   故此处只管形状与排版。 */
.pkg-icon-fb {
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: var(--radius-chip); color: var(--c-on-accent); font-weight: 700; letter-spacing: -.5px;
  line-height: 1;
}
</style>
