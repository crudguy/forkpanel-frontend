<script setup lang="ts">
/**
 * AI 运维助手（#52 / 后端 routes/assistant.rs）。
 *
 * 两种显式意图：自由输入走 chat（原样转发消息，展示模型生成内容）；
 * 快捷提问 / 页面解释走 diagnose（规则体检 + 可选 LLM 人话解读）。
 * 意图由入口决定，关键词只在 diagnose 模式内选诊断域，不参与意图判定。
 * LLM 未配置 / 停用 / 失败时展示明确状态，不把降级报告伪装成成功。
 * 护栏：助手只读——「查看相关页面」仅导航到对应视图，处置由用户人工确认。
 */
import { ref, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { useAuthStore } from '@/stores/auth'
import { fmtKib, fmtUptime, type AssistantReport, type AssistantFinding, type AssistantMode, type LlmStatus } from '@/api/types'
import { assistantMode, shouldShowDiagnostics, type AskSource } from '@/utils/assistantMode'
import { pageContextTitle } from '@/composables/assistantContext'
import Icon from '@/components/Icon.vue'
import EmptyState from '@/components/EmptyState.vue'

const auth = useAuthStore()
const router = useRouter()
const route = useRoute()
const canOpen = computed(() => auth.can('system.view'))

/** 随页上下文：路由守卫在进入本页时自动带上 ?ctx=<来源页标题>，用作提问前缀，
 *  让「解释这个页面」一句话就能问。后端 diagnose 不消费 ctx（纯前端偏好增强），
 *  但带上页面名用户更容易把问题说清、关键词路由也更准。
 *  口径与注入侧共用 pageContextTitle，避免两边各写一份过滤/截断规则。 */
const ctxPage = computed(() => pageContextTitle(route.query.ctx))
function askAboutPage() {
  if (ctxPage.value) ask(`解释一下「${ctxPage.value}」这个页面：它负责什么、常见问题有哪些`, 'page')
}

const question = ref('')
const busy = ref(false)
const errorMsg = ref('')
/** 问答历史（本地 state，不持久化——诊断数据无留存价值） */
const turns = ref<Array<{ q: string; mode: AssistantMode; report: AssistantReport | null; err?: string }>>([])

const chips = ['系统体检', '为什么 CPU 高', '最近的报错', '安全风险', '备份状况'] as const

async function ask(q: string, source: AskSource = 'input') {
  const text = q.trim()
  if (!text || busy.value) return
  // 意图由入口显式决定，不靠关键词猜；后端 diagnose 内的关键词路由只选诊断域。
  const mode = assistantMode(source)
  busy.value = true
  errorMsg.value = ''
  const turn = { q: text, mode, report: null as AssistantReport | null, err: undefined as string | undefined }
  turns.value.push(turn)
  try {
    turn.report = await api.post<AssistantReport>(API.assistant.diagnose(), { question: text, mode })
    question.value = ''   // 成功才清空：失败时保留问题，用户可直接重试
  } catch (e) {
    turn.err = errorText(e)
  } finally {
    busy.value = false
  }
}

/** 报告整体等级：有 crit 用红、有 warn 用黄、否则绿 */
function worst(r: AssistantReport): 'crit' | 'warn' | 'ok' {
  if (r.findings.some(f => f.severity === 'crit')) return 'crit'
  if (r.findings.some(f => f.severity === 'warn')) return 'warn'
  return 'ok'
}

const sevLabel: Record<AssistantFinding['severity'], string> = { crit: '严重', warn: '风险', info: '提醒' }

/** 失败状态的简短标签；llm_error 由后端给分类原因，前端不改写。 */
const llmStatusText: Record<LlmStatus, string> = {
  used: '',
  not_configured: '模型未配置',
  disabled: '模型已停用',
  failed: '模型调用失败',
}

</script>

<template>
  <div>
    <EmptyState v-if="!canOpen" title="无权访问诊断助手" />

    <template v-else>
      <!-- 提问区 -->
      <div class="ask glass">
        <div class="chips">
          <button v-for="c in chips" :key="c" class="chip" :disabled="busy" @click="ask(c, 'chip')">{{ c }}</button>
        </div>
        <div v-if="ctxPage" class="ctx-page">
          <span class="ctx-chip">正在查看：{{ ctxPage }}</span>
          <button class="chip ctx-ask" :disabled="busy" @click="askAboutPage">解释这个页面</button>
        </div>
        <div class="row">
          <input
            v-model="question" class="inp" type="text" :disabled="busy"
            placeholder="问点什么，例如：什么是反向代理 / 为什么 CPU 高"
            @keyup.enter="ask(question)"
          >
          <button class="btn-primary" :disabled="busy || !question.trim()" @click="ask(question)">
            <Icon name="sparkles" :size="15" /> {{ busy ? '处理中…' : '发送' }}
          </button>
        </div>
        <p v-if="errorMsg" class="err" role="alert">{{ errorMsg }}</p>
      </div>

      <!-- 空态 -->
      <p v-if="turns.length === 0 && !busy" class="empty-inline">
        输入问题或点上面的快捷提问。诊断采集：指标 · 进程 · 服务状态 · 系统日志 · 安全基线 · 备份记录。
      </p>

      <!-- 问答历史 -->
      <section v-for="(t, i) in turns" :key="i" class="turn">
        <p class="q"><Icon name="chevron" :size="13" /> {{ t.q }}</p>

        <p v-if="t.err" class="err" role="alert">{{ t.err }}</p>

        <template v-else-if="t.report">
          <div class="report" :class="worst(t.report)">
            <!-- chat：模型生成内容为主响应 -->
            <p v-if="t.report.answer" class="answer">
              <Icon name="sparkles" :size="14" />
              <span>{{ t.report.answer }}</span>
            </p>

            <!-- LLM 状态：未配置 / 停用 / 失败必须显式暴露，不得静默 -->
            <p v-if="t.report.llm_status && t.report.llm_status !== 'used'" class="llm-status" role="status">
              <Icon name="alert-circle" :size="14" />
              <span>{{ llmStatusText[t.report.llm_status] }}<template v-if="t.report.llm_error"> · {{ t.report.llm_error }}</template></span>
            </p>

            <!-- 规则诊断只在 diagnose 模式展示：chat 不应看起来像一份体检报告 -->
            <template v-if="shouldShowDiagnostics(t.mode)">
              <p class="summary">
                <Icon :name="worst(t.report) === 'ok' ? 'check' : 'alert'" :size="14" />
                {{ t.report.summary }}
              </p>

              <!-- LLM 人话解读（仅当面板已配置 LLM 时返回） -->
              <p v-if="t.report.narrative" class="narrative">
                <Icon name="sparkles" :size="14" />
                <span>{{ t.report.narrative }}</span>
              </p>

              <!-- 体检基线 -->
              <div class="ctx">
                <span>CPU {{ t.report.ctx.cpu_pct.toFixed(0) }}%</span>
                <span>load {{ t.report.ctx.load1.toFixed(1) }} / {{ t.report.ctx.load5.toFixed(1) }} / {{ t.report.ctx.load15.toFixed(1) }}</span>
                <span>内存 {{ fmtKib(t.report.ctx.mem_used_kib) }} / {{ fmtKib(t.report.ctx.mem_total_kib) }}</span>
                <span v-if="t.report.ctx.top_disk">磁盘 {{ t.report.ctx.top_disk.mount }} {{ t.report.ctx.top_disk.used_pct.toFixed(0) }}%</span>
                <span>进程 {{ t.report.ctx.proc_count }}</span>
                <span>运行 {{ fmtUptime(t.report.ctx.uptime_sec) }}</span>
                <span class="scope-tag">域：{{ t.report.scope }}</span>
              </div>

              <!-- 发现卡片 -->
              <article v-for="f in t.report.findings" :key="f.id" class="finding" :class="f.severity">
                <header>
                  <span class="badge" :class="f.severity">{{ sevLabel[f.severity] }}</span>
                  <strong>{{ f.title }}</strong>
                </header>
                <ul class="evidence">
                  <li v-for="(e, j) in f.evidence" :key="j">{{ e }}</li>
                </ul>
                <p class="sug">{{ f.suggestion }}</p>
                <button v-if="f.action?.kind === 'navigate'" class="btn-ghost go" @click="router.push(f.action.view)">
                  查看相关页面 <Icon name="chevron" :size="13" />
                </button>
              </article>
            </template>
          </div>
        </template>
      </section>
    </template>
  </div>
</template>

<style scoped>
/* 提问区是全页第一落点：顶部渐变细线 + 更实的底 + 阴影，让它从页面里"浮"出来，
   一眼就知道从这里开始。 */
.ask {
  position: relative; overflow: hidden;
  padding: 18px; border: 1px solid var(--c-border-strong);
  border-radius: var(--radius-md); margin-bottom: 16px;
  background: var(--c-glass); box-shadow: var(--shadow);
}
.ask::before {
  content: ''; position: absolute; inset: 0 0 auto 0; height: 2px;
  background: var(--gradient);
}
/* 快捷提问做成"可点的引导按钮"，而非透明过滤器标签。 */
.chips { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.chip {
  border: 1px solid var(--c-border-strong); background: var(--c-surface-2); color: var(--c-text-dim);
  padding: 6px 13px; border-radius: 999px; font-size: var(--fs-12-5); cursor: pointer;
  transition: border-color .15s, color .15s, background .15s;
}
.chip:hover:not(:disabled) { border-color: var(--c-primary); color: var(--c-primary); background: var(--c-primary-soft); }
.ctx-page { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.ctx-chip { font-size: var(--fs-12); color: var(--c-text-dim); background: var(--c-surface-2); padding: 3px 9px; border-radius: 999px; }
.ctx-ask { font-size: var(--fs-12-5); }
.row { display: flex; gap: 10px; }
/* .row 是全局通用类，main.css 里另有 `.row input` 固定 38px，需更高特异性覆盖。 */
.ask .row .inp {
  flex: 1; min-width: 0; height: 44px; background: var(--c-surface); border: 1px solid var(--c-border);
  border-radius: var(--radius-sm); padding: 0 14px; color: var(--c-text); font-size: var(--fs-14);
  transition: border-color .15s, box-shadow .15s;
}
.inp::placeholder { color: var(--c-text-mute); }
.inp:focus { outline: none; border-color: var(--c-primary); box-shadow: var(--glow); }
/* 局部放大全局主按钮，强化"发送"这一核心动作。 */
.ask .btn-primary { padding: 10px 20px; font-size: var(--fs-14); white-space: nowrap; }
.turn { margin: 18px 0; }
/* 用户提问：橙色竖条 + 更亮的加粗字，与下方回答形成清晰的对话层次。 */
.q {
  color: var(--c-text); font-size: var(--fs-14); font-weight: 600;
  margin: 0 0 10px; display: flex; align-items: center; gap: 8px;
  padding-left: 11px; border-left: 3px solid var(--c-primary);
}
.q :deep(svg) { color: var(--c-primary); flex: 0 0 auto; }

.report { border: 1px solid var(--c-border); border-radius: var(--radius-md); padding: 16px; background: var(--c-glass); }
.report.crit { border-color: var(--c-danger); box-shadow: 0 0 0 1px var(--c-danger-soft); }
.report.warn { border-color: var(--c-warn); }
/* 诊断主结论：报告里最重要的一句，加粗放大做视觉锚点。 */
.summary {
  display: flex; align-items: center; gap: 8px;
  font-size: var(--fs-15); font-weight: 600; line-height: 1.4;
  margin: 0 0 12px; color: var(--c-text);
}
.summary :deep(svg) { flex: 0 0 auto; }
.report.crit .summary { color: var(--c-danger); }
.report.warn .summary { color: var(--c-warn); }
/* chat 主答案：整份响应的核心输出，橙色左边框强调，与解读拉开层级。 */
.answer {
  display: flex; align-items: flex-start; gap: 10px; font-size: var(--fs-14); font-weight: 500;
  margin: 0 0 12px; padding: 13px 15px; border-radius: var(--radius-sm); line-height: 1.6;
  background: var(--c-primary-soft);
  border: 1px solid var(--c-primary-soft); border-left: 3px solid var(--c-primary);
  color: var(--c-text);
}
/* LLM 人话解读是结论下的补充，弱化一档，避免和 answer 抢焦点。 */
.narrative {
  display: flex; align-items: flex-start; gap: 9px; font-size: var(--fs-13);
  margin: 0 0 12px; padding: 10px 13px; border-radius: var(--radius-sm); line-height: 1.55;
  background: var(--c-surface); border: 1px solid var(--c-border); color: var(--c-text-dim);
}
.narrative :deep(svg), .answer :deep(svg) { color: var(--c-primary); flex: 0 0 auto; margin-top: 2px; }
.narrative span, .answer span { white-space: pre-wrap; }
.llm-status {
  display: flex; align-items: flex-start; gap: 7px; font-size: var(--fs-12-5);
  margin: 0 0 10px; padding: 8px 12px; border-radius: var(--radius-sm);
  background: var(--c-warn-bg); color: var(--c-warn);
}
.llm-status span { word-break: break-word; }

.ctx {
  display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: var(--fs-12); color: var(--c-text-mute);
  font-family: var(--mono); border-bottom: 1px dashed var(--c-border); padding-bottom: 9px; margin-bottom: 10px;
}
.scope-tag { margin-left: auto; }

/* 发现卡片按严重度分层：crit 用实红徽章 + 淡红底最抢眼，warn/info 依次减弱。 */
.finding {
  border: 1px solid var(--c-border); border-left-width: 3px; border-radius: var(--radius-sm);
  padding: 11px 13px; margin-bottom: 10px; background: var(--c-surface);
}
.finding.crit { border-left-color: var(--c-danger); background: var(--c-danger-soft); }
.finding.warn { border-left-color: var(--c-warn); }
.finding.info { border-left-color: var(--c-ok); }
.finding header { display: flex; align-items: center; gap: 9px; margin-bottom: 7px; }
.finding header strong { font-size: var(--fs-14); }
.badge { font-weight: 700; font-size: var(--fs-12-5); padding: 2px 8px; border-radius: var(--radius-chip); }
.badge.crit { background: var(--c-danger-fill); color: var(--c-on-accent); }
.badge.warn { background: var(--c-warn-bg); color: var(--c-warn); }
.badge.info { background: var(--c-ok-soft); color: var(--c-ok); }

.evidence { margin: 0 0 6px; padding-left: 18px; color: var(--c-text-dim); font-family: var(--mono); font-size: var(--fs-12); }
.evidence li { margin: 2px 0; word-break: break-all; }
.sug { color: var(--c-text-mute); font-size: var(--fs-12-5); margin: 0 0 8px; }
.go { font-size: var(--fs-12-5); }
/* 空态：虚线引导块 + 渐变圆点，明确"此处开始提问"，不再是一行灰字。 */
.empty-inline {
  display: flex; align-items: center; gap: 9px; margin: 0; padding: 14px 16px;
  border: 1px dashed var(--c-border-strong); border-radius: var(--radius-md);
  color: var(--c-text-dim); font-size: var(--fs-13); background: var(--c-glass);
}
.empty-inline::before {
  content: ''; flex: 0 0 auto; width: 9px; height: 9px; border-radius: 50%;
  background: var(--gradient); box-shadow: 0 0 0 4px var(--c-primary-soft);
}
</style>
