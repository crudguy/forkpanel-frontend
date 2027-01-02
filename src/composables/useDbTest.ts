/**
 * 数据库连接「连通性自检」（从 DatabasesView 抽离）。
 *
 * 一条最小语句（SELECT 1 / PING）真的连一次。`client_ready` 只说本机装了
 * 客户端工具，不代表连接可达——那句边界就写在列表徽标的 title 里。
 * 建好连接后当场确认口令 / 网络 / 权限，而不是等备份失败才暴露。
 *
 * 三个入口共用同一套状态与载荷口径：
 *   - 列表行（已存连接，只需 id）
 *   - 新增卡（无 id，按表单值）
 *   - 编辑弹窗（id + 表单值：口令留空时后端沿用已存密文）
 *
 * ⚠️ 成败由后端 `data.ok` 表达（连接失败也是 HTTP 200）：不能按 HTTP 状态
 * 判成败，否则「连不上」会被当成系统故障，页面红条一盖就看不清原因。
 */
import { ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import { toast } from '@/composables/useToast'

export type TestState =
  | { status: 'testing' }
  | { status: 'ok'; ms: number }
  | { status: 'fail'; msg: string }

/** 前端超时比后端命令超时（20s）长：默认 15s 会先于后端失败，白白拿到"请求超时"。 */
export const TEST_TIMEOUT_MS = 30_000

/**
 * 表单 → 请求体。与 create/saveEdit 的提交口径一致：空串不发（后端把空串视同未填）。
 * 外部引擎才带 host/port/user/password；本地文件型引擎（SQLite）这些字段无意义。
 */
export function formTestPayload(
  f: { engine: string; host: string; port: string; user: string; password: string; default_db: string },
  isLocalEngine: (key: string) => boolean,
) {
  const ext = !isLocalEngine(f.engine)
  return {
    engine: f.engine,
    host: ext ? (f.host || undefined) : undefined,
    port: ext && f.port ? Number(f.port) : undefined,
    user: ext && f.user.trim() ? f.user.trim() : undefined,
    password: ext && f.password ? f.password : undefined,
    default_db: f.default_db || undefined,
  }
}

/** 按钮文案：结果就地反馈在按钮上，不额外占一行、不搅动表格列宽。 */
export function testLabel(s: TestState | null | undefined): string {
  if (!s) return '测试'
  if (s.status === 'testing') return '测试中…'
  return s.status === 'ok' ? `正常 ${s.ms}ms` : '连接失败'
}

/** 悬停看完整原因（按钮只有几个字放不下 stderr）。 */
export function testTitle(s: TestState | null | undefined, idle: string): string {
  if (!s) return idle
  if (s.status === 'fail') return s.msg
  if (s.status === 'ok') return `连通，耗时 ${s.ms} ms`
  return '正在连接…'
}

/** 真正打一次 /db/test-connection，把 HTTP 200 + data.ok 归一成 TestState。 */
export async function runTest(payload: Record<string, unknown>): Promise<TestState> {
  try {
    const r = await api.post<{ ok: boolean; latency_ms: number; error?: string }>(
      API.db.testConnection(), payload, { signal: AbortSignal.timeout(TEST_TIMEOUT_MS) },
    )
    return r.ok
      ? { status: 'ok', ms: r.latency_ms }
      : { status: 'fail', msg: r.error || '连接失败' }
  } catch (e) {
    // 4xx（参数非法/权限/平台不支持）走这里；errorText 会取 detail.reason
    return { status: 'fail', msg: errorText(e) }
  }
}

export function useDbTest(isLocalEngine: (key: string) => boolean) {
  const connTests = ref<Record<number, TestState>>({})
  const createTest = ref<TestState | null>(null)
  const editTest = ref<TestState | null>(null)

  async function testConn(c: { id: number; name: string }) {
    connTests.value[c.id] = { status: 'testing' }
    const s = await runTest({ id: c.id })
    connTests.value[c.id] = s
    // 失败原因可能是一整段 stderr：按钮 title 只能悬停看，再弹一条可读的 toast
    if (s.status === 'fail') toast(`「${c.name}」${s.msg}`, 'err')
  }

  async function testCreateForm(f: Parameters<typeof formTestPayload>[0]) {
    createTest.value = { status: 'testing' }
    const s = await runTest(formTestPayload(f, isLocalEngine))
    createTest.value = s
    if (s.status === 'fail') toast(s.msg, 'err')
  }

  async function testEditForm(id: number, f: Parameters<typeof formTestPayload>[0]) {
    editTest.value = { status: 'testing' }
    const s = await runTest({ id, ...formTestPayload(f, isLocalEngine) })
    editTest.value = s
    if (s.status === 'fail') toast(s.msg, 'err')
  }

  return {
    connTests, createTest, editTest,
    testConn, testCreateForm, testEditForm,
  }
}
