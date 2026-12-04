<script setup lang="ts">
/**
 * 目录与位置：面板装到了哪 / 数据在哪 / 日志在哪 / Web 服务器是哪来的。
 *
 * **为什么独立成页**：原先这块内容挂在「实时趋势」页最底部，而没有用户
 * 想查"装到哪"时会去点"实时趋势"。真机实测原位置在 1139px 处、视口仅 577px，
 * 两屏之外——等于藏起来。2026-11-19 再由「主机监控」的 Tab 提升为侧栏
 * 「系统」组一级页 /dirs：它是部署事实，不属监控指标域。
 */
import DirectoriesPanel from '@/components/DirectoriesPanel.vue'
import HintTip from '@/components/HintTip.vue'
</script>

<template>
  <div class="dirs-view">
    <!-- 说明段收进气泡：区块标题（"目录与文件位置"）在 DirectoriesPanel 组件里，
         本页改不动它，故在此挂一个最小锚点（ⓘ），不另造版面结构。 -->
    <div class="dirs-tip">
      <HintTip wide label="目录说明">
        <p>以下路径来自面板运行时的实际配置，改 config.toml 的 [paths] 后会自动同步。</p>
        <p>面板<b>只安装自身一个二进制</b>；Web 服务器与站点数据库由系统安装，面板自身数据存内置 SQLite。</p>
      </HintTip>
    </div>
    <DirectoriesPanel />
  </div>
</template>

<style scoped>
.dirs-view { display: flex; flex-direction: column; gap: 4px; }
/* 最小锚点：右对齐贴住面板顶栏，ⓘ 悬停展开整段说明。 */
.dirs-tip { display: flex; justify-content: flex-end; }
</style>
