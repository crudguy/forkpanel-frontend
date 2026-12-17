/**
 * 数据库连接「只读浏览」（连接 → 库 →（schema）→ 表 → 行预览，从 DatabasesView 抽离）。
 *
 * 「库」的下一级在各引擎里不是同一种东西（MySQL/MariaDB 下直接是表；PG 下是 schema；
 * SQLite 的「库」其实是文件里的 catalog），所以 `schemas` 是后端如实回答的结果，
 * 空数组 = 该引擎没有这一层，而不是「这一层是空的」。层级判定与文案复用 dbBrowsePath.ts。
 *
 * 时序守卫（本模块最值钱的部分）：`browseSeq` 每次下钻/翻页自增，异步响应回来时
 * 比对序号，丢弃过期结果。否则快速切库/翻页会出现「刚点进去闪一下空库再变成有表」，
 * 或者旧表的数据盖到新表上。
 */
import { ref, computed, watch, type Ref } from 'vue'
import { api, errorText } from '@/api/client'
import { API } from '@/api/endpoints'
import {
  dbCrumbs, dbHint, dbLevel, defaultSchema, resolveInitialDb,
  type DbLevelInput, type DbSchemaNode,
} from '@/composables/dbBrowsePath'
import { PAGE_SIZE_ALL } from '@/composables/useTableControls'
import { fetchAllPages } from '@/composables/fetchAllPages'

/** 视图注入的共享状态：页面级错误、当前页签、忙碌位。 */
export interface BrowseDeps {
  error: Ref<string>
  tab: Ref<string>
  busy: Ref<boolean>
  /** 本地文件型引擎判定（SQLite），首次浏览自动选中 default_db 时用 */
  isLocalEngine: (key: string) => boolean
}

export interface DbConnRef {
  id: number
  name: string
  engine: string
  default_db: string | null
}

export interface DbTableInfo { name: string; rows: number; engine: string | null; kind?: 'table' | 'view' }
export interface RowsData { columns: string[]; rows: (string | null)[][]; page: number; total: number }

export interface BrowseState {
  conn: DbConnRef
  dbs: string[]
  db: string
  schemas: DbSchemaNode[]
  schema: string
  tables: DbTableInfo[]
  tablesLoading: boolean
  table: string
  data: RowsData | null
}

/** 每次浏览的每页条数（可切换，回传到后端 page_size）；默认 50 沿用历史值 */
export const BROWSE_DEFAULT_SIZE = 50
/** 后端单页上限 200（routes/databases.rs page_size.clamp(1, 200)）：逐页取「全部」时的请求条数 */
const BROWSE_ALL_CHUNK = 200

/** 浏览分页的总页数（依赖当前表的总行数与每页条数）。抽成纯函数便于单测。 */
export function browsePageCount(b: BrowseState | null, size: number): number {
  if (!b?.data || size <= 0) return 1  // size 来自 <select>，被篡改成 0 时不得除零得 Infinity
  return Math.max(1, Math.ceil(b.data.total / size))
}

/** 层级判定输入集中一处：模板里不再写复合表达式——那正是「点哪一层都说无表」的来源。 */
export function browseLevelInput(b: BrowseState | null): DbLevelInput {
  if (!b) return { db: '', schemas: [], schema: '', tables: [], tablesLoading: false }
  return {
    db: b.db, schemas: b.schemas, schema: b.schema,
    tables: b.tables, tablesLoading: b.tablesLoading,
  }
}

export function useDbBrowse(deps: BrowseDeps) {
  const browse = ref<BrowseState | null>(null)
  const browseSize = ref(BROWSE_DEFAULT_SIZE)
  /** 选「全部」但表行数超过逐页拉取硬顶时置真（页面据此显示可见提示） */
  const allTruncated = ref(false)
  const exporting = ref(false)
  let browseSeq = 0

  const browsePage = computed(() => browsePageCount(browse.value, browseSize.value))
  const browseInput = computed(() => browseLevelInput(browse.value))
  const bLevel = computed(() => dbLevel(browseInput.value))
  const bHint = computed(() =>
    browse.value ? dbHint(bLevel.value, browseInput.value, browse.value.conn.engine) : null)
  const bCrumbs = computed(() => dbCrumbs(browseInput.value))

  async function openBrowse(c: DbConnRef) {
    deps.error.value = ''
    deps.tab.value = 'data'
    const seq = ++browseSeq
    browse.value = {
      conn: c, dbs: [], db: '', schemas: [], schema: '',
      tables: [], tablesLoading: false, table: '', data: null,
    }
    try {
      const dbs = await api.get<string[]>(API.db.databases(c.id))
      if (seq !== browseSeq || !browse.value) return
      browse.value.dbs = dbs ?? []
      // 「当前库」就是连接的 default_db（SQL 控制台走的也是它）。命中清单才自动下钻，
      // 否则保留「选择库…」让人手选——不猜一个库，猜错了看到的是别的库的数据。
      const initial = resolveInitialDb(deps.isLocalEngine(c.engine), c.default_db, browse.value.dbs)
      if (initial) await pickDb(initial)
    } catch (e) { if (seq === browseSeq) deps.error.value = errorText(e) }
  }

  /** 选库：清空所有下游状态，再按该库**重新**查下一级与表清单 */
  async function pickDb(db: string) {
    const b = browse.value; if (!b) return
    const seq = ++browseSeq
    b.db = db
    b.schemas = []; b.schema = ''
    b.tables = []; b.table = ''; b.data = null
    b.tablesLoading = true
    try {
      const schemas = await api.get<DbSchemaNode[]>(API.db.schemas(b.conn.id, db))
      if (seq !== browseSeq) return
      b.schemas = schemas ?? []
      // 有 schema 层时自动选中可预览的第一个（PG 恒为 public）：
      // tables() 本来就只读 public，界面停在"未选"与事实不符。
      b.schema = defaultSchema(b.schemas)
    } catch (e) { if (seq === browseSeq) deps.error.value = errorText(e) }
    await loadTables()
  }

  /** 选 schema（仅 PG 有这一层）：换 schema 必须重查表，否则表清单还是上一个 schema 的 */
  async function pickSchema(schema: string) {
    const b = browse.value; if (!b) return
    b.schema = schema
    b.table = ''; b.data = null
    await loadTables()
  }

  async function loadTables() {
    const b = browse.value; if (!b || !b.db) return
    const seq = ++browseSeq
    const connId = b.conn.id, db = b.db
    b.tablesLoading = true
    try {
      const tables = await api.get<DbTableInfo[]>(API.db.tables(connId, db))
      if (seq !== browseSeq) return
      b.tables = tables ?? []
    } catch (e) { if (seq === browseSeq) { deps.error.value = errorText(e); b.tables = [] } }
    finally { if (seq === browseSeq) b.tablesLoading = false }
  }

  function changeBrowseSize(n: number) {
    browseSize.value = n
    if (browse.value?.table) void pickTable(browse.value.table, 1)
  }

  async function pickTable(table: string, page = 1) {
    const b = browse.value; if (!b || !table) { if (b) b.data = null; return }
    const seq = ++browseSeq
    const connId = b.conn.id, db = b.db
    b.table = table
    allTruncated.value = false
    try {
      if (browseSize.value === PAGE_SIZE_ALL) {
        // 服务端 page_size 封顶 200：逐页取到「全部」，触到硬顶即停并如实提示
        let columns: string[] = []
        const res = await fetchAllPages<(string | null)[]>({
          chunk: BROWSE_ALL_CHUNK,
          fetchPage: async (p) => {
            const url = `${API.db.rows(connId, db, table)}?page=${p}&page_size=${BROWSE_ALL_CHUNK}`
            const d = await api.get<RowsData>(url)
            if (!columns.length) columns = d?.columns ?? []
            return { items: d?.rows ?? [], total: d?.total }
          },
        })
        if (seq !== browseSeq) return
        b.data = { columns, rows: res.rows, page: 1, total: res.total ?? res.rows.length }
        allTruncated.value = res.truncated
      } else {
        const url = `${API.db.rows(connId, db, table)}?page=${page}&page_size=${browseSize.value}`
        const data = await api.get<RowsData>(url)
        if (seq !== browseSeq) return
        b.data = data
      }
    } catch (e) {
      if (seq === browseSeq) { deps.error.value = errorText(e); b.data = null; allTruncated.value = false }
    }
  }

  function closeBrowse() { browseSeq++; browse.value = null; deps.tab.value = 'conns' }

  /** 导出当前表为 CSV：走 api.download 拿 Blob + object URL，不走 window.open
   *  （后者拿不到 4xx 响应体，后端「请用 SQL 控制台加 WHERE 收窄」就白写了）。 */
  async function exportCsv() {
    const b = browse.value
    if (!b || !b.table) return
    exporting.value = true
    try {
      const blob = await api.download(API.db.exportCsv(b.conn.id, b.db, b.table))
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `${b.table}.csv`
      a.click()
      URL.revokeObjectURL(a.href)  // 立即回收，留着会钉住整个 Blob 直到页面卸载
    } catch (e) {
      deps.error.value = errorText(e)
    } finally {
      exporting.value = false
    }
  }

  return {
    browse, browseSize, allTruncated, exporting,
    browsePage, bLevel, bHint, bCrumbs,
    openBrowse, pickDb, pickSchema, loadTables, changeBrowseSize, pickTable, closeBrowse, exportCsv,
  }
}
