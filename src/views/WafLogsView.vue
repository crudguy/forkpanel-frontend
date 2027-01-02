<script setup lang="ts">
/**
 * 日志中心「WAF 日志」Tab：聚合查看各站点被拦截 / 拒绝的请求（403 / 405 / 429）。
 *
 * 数据与筛选口径完全复用 `useWafEvents`（WAF 页「日志与告警」同一实现）：
 * 本页只做只读呈现，不改 WAF 配置、不改告警——WAF 模块自身功能保持不动。
 * 站点清单只用于筛选下拉与「哪些站点没开独立日志」的提示；拉取失败不阻断事件列表。
 */
import { ref, onMounted } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import type { Site } from '@/api/types'
import HintTip from '@/components/HintTip.vue'
import Icon from '@/components/Icon.vue'
import RefreshBtn from '@/components/RefreshBtn.vue'
import TablePager from '@/components/TablePager.vue'
import WafEventTable from '@/components/WafEventTable.vue'
import { ALL_PAGES_MAX_ROWS } from '@/composables/fetchAllPages'
import { PAGE_SIZE_ALL } from '@/composables/useTableControls'
import { useWafEvents } from '@/composables/useWafEvents'

const sites = ref<Site[]>([])
const sitesErr = ref('')

const {
  events, filters, loading, error, hasMore, allTruncated, size, page,
  threatLogTip, sitesWithoutLog,
  loadEvents, changeSize, gotoPage,
} = useWafEvents(sites)

async function loadSites() {
  sitesErr.value = ''
  try {
    sites.value = (await api.get<Site[]>(API.sites.list())) ?? []
  } catch (e) {
    // 站点清单只影响筛选下拉：失败时如实提示，但事件列表仍按「全部站点」加载
    sitesErr.value = errorText(e)
  }
}

onMounted(async () => {
  await loadSites()
  void loadEvents()
})
</script>

<template>
  <div class="view list-fill">
    <div class="card flush toolbar-card list-card">
      <div class="card-toolbar">
        <Icon name="shield" :size="15" class="sec-ico" />
        <span class="sec-title">WAF 威胁日志</span>
        <HintTip wide label="WAF 威胁日志说明" :text="threatLogTip">
          <p>仅采集<b>开了独立 access log</b>的站点{{ sitesWithoutLog ? `（当前 ${sitesWithoutLog} 个站点未开，不会出现在此）` : '' }}。
            要开启某站日志，到「网站 → 编辑站点」打开独立日志。</p>
        </HintTip>
        <span class="count">{{ size === PAGE_SIZE_ALL ? `共 ${events.length} 条` : `本页 ${events.length} 条` }}</span>
        <span class="spacer" />
        <RouterLink class="btn-ghost btn-sm" to="/waf" title="去 WAF 页调整各站 WAF / 访问控制配置">
          <Icon name="gear" :size="14" /><span class="tool-label">WAF 配置</span>
        </RouterLink>
        <RefreshBtn :disabled="loading" sm @click="loadEvents()" />
      </div>

      <div class="evt-filters">
        <select v-model="filters.site" :disabled="loading" aria-label="按站点筛选">
          <option value="">全部站点</option>
          <option v-for="s in sites" :key="s.id" :value="s.name">{{ s.name }}</option>
        </select>
        <select v-model="filters.status" :disabled="loading" aria-label="按状态码筛选">
          <option value="">全部状态</option>
          <option value="403">403 拦截</option>
          <option value="405">405 方法拒绝</option>
          <option value="429">429 限速</option>
        </select>
        <button class="btn-ghost btn-sm" :disabled="loading" @click="loadEvents()">筛选</button>
      </div>

      <p v-if="sitesErr" class="hint-note is-warn" role="status">
        <Icon name="info" :size="14" class="ic" />
        <span>站点清单加载失败（{{ sitesErr }}），下方仍按全部站点展示事件；筛选下拉暂不可选。</span>
      </p>
      <p v-if="allTruncated" class="hint-note is-warn" role="status">
        <Icon name="info" :size="14" class="ic" />
        <span>事件较多，「全部」单次最多加载 {{ ALL_PAGES_MAX_ROWS }} 条（当前 {{ events.length }} 条）；可按站点或状态缩小筛选范围。</span>
      </p>
      <p v-if="error" class="err-bar" role="alert">
        <Icon name="alert" :size="15" class="ic" /><span>{{ error }}</span>
        <button class="btn-ghost btn-sm err-retry" type="button" @click="loadEvents()">重试</button>
      </p>

      <!-- 与 WAF 页「日志与告警」共用同一张事件表（模板 + 列宽单一来源） -->
      <WafEventTable :events="events" :loading="loading" :error="error"
        label="WAF 威胁日志" empty-title="暂无 WAF 威胁事件"
        empty-hint="开启站点的独立 access log 后，被拦截的请求（403/405/429）会在这里出现" />

      <!-- 事件流无总数：TablePager 走 total=null 分支，只说「第 X 页」；「全部」按 500/批拉取 -->
      <TablePager :total="null" :page="page" :size="size" :has-next="hasMore"
        @update:page="gotoPage" @update:size="changeSize" />
    </div>
  </div>
</template>

<style scoped>
/* 筛选条宽度收敛（事件表本体与列宽见 components/WafEventTable.vue） */
.evt-filters { display: flex; gap: 8px; align-items: center; padding: 0 14px 10px; flex-wrap: wrap; }
/* 全局 input/select{width:100%} 会让两个下拉各撑满一整行，按控件实宽收敛 */
.evt-filters select { flex: 0 1 180px; width: auto; }
</style>
