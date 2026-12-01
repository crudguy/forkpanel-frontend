/**
 * cron 字段「三头对齐」守卫：后端 struct ↔ OpenAPI schema ↔ 前端表单/类型。
 *
 * 为什么必须三头都比：任一头漏字段都不会被 tsc/build 拦住——
 * - 后端有、契约无：前端按契约生成客户端时字段直接消失；
 * - 契约有、前端表单无：用户永远改不了这个字段，后端能力形同虚设；
 * - 前端有、后端无：请求带未知字段被静默忽略（或 400）。
 *
 * 判据指向**被检查的那份文件本身**，不写「全仓 grep 到就算过」：
 * 把字段从真实 struct / schema / 表单里删掉，本守卫必须转红。
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'

const BE = new URL('../../../forkpanel-backend/crates/panel-api/src/routes/cron.rs', import.meta.url)
const CONTRACT = new URL('../../../forkpanel-backend/docs/api/openapi.yaml', import.meta.url)
const VIEW = new URL('./CronView.vue', import.meta.url)

const available = existsSync(BE) && existsSync(CONTRACT) && existsSync(VIEW)
const be = available ? readFileSync(BE, 'utf8') : ''
const contract = available ? readFileSync(CONTRACT, 'utf8') : ''
const view = available ? readFileSync(VIEW, 'utf8') : ''

/** 去行注释：注释里提到的字段名不能算作真实定义。 */
function noComments(s: string): string {
  return s.split('\n').map(l => l.replace(/\/\/.*$/, '')).join('\n')
}

/** 抓 `pub struct Xxx { ... }` 里的字段名。 */
function rustStruct(src: string, name: string): string[] {
  const m = new RegExp(`pub struct ${name}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(noComments(src))
  expect(m, `后端找不到 struct ${name}`).not.toBeNull()
  return [...m![1].matchAll(/^\s*pub\s+(\w+)\s*:/gm)].map(x => x[1]).sort()
}

/** 抓 schema 的 properties 键（schema 名 4 空格 / 元字段 6 / 属性 8 空格）。 */
function yamlSchema(src: string, name: string): string[] {
  const start = new RegExp(`^    ${name}:\\s*$`, 'm').exec(src)
  expect(start, `契约找不到 schema ${name}`).not.toBeNull()
  const rest = src.slice(start!.index + start![0].length)
  const end = /^    \S/m.exec(rest)
  expect(end, `schema ${name} 没有结束边界`).not.toBeNull()
  const block = rest.slice(0, end!.index)
  const props = /^      properties:\s*$/m.exec(block)
  expect(props, `schema ${name} 没有 properties`).not.toBeNull()
  // block 已在下一个 schema 处截断，properties 之后无需再找结束边界。
  const propsRest = block.slice(props!.index + props![0].length)
  return [...propsRest.matchAll(/^        (\w+):/gm)].map(x => x[1]).sort()
}

/** 抓 `interface Xxx { ... }` 里的 TS 字段名（含同行多个 `a: t; b: t`）。 */
function tsInterface(src: string, name: string): string[] {
  const m = new RegExp(`interface ${name}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(noComments(src))
  expect(m, `前端找不到 interface ${name}`).not.toBeNull()
  return [...m![1].matchAll(/(\w+)\s*\??\s*:/g)].map(x => x[1]).sort()
}

/** 抓对象字面量里的键：从 `ref({` / `= {` 起做花括号配对。 */
function objectKeys(src: string, anchor: string): string[] {
  // 必须先剔注释再定位：注释被削短会让「原文索引」与「干净文本索引」错位，
  // 从错位的 index 往后找 `{` 会抓到注释里的花括号，得到恒空集合。
  const clean = noComments(src)
  const i = clean.indexOf(anchor)
  expect(i, `前端找不到 ${anchor}`).toBeGreaterThan(-1)
  const open = clean.indexOf('{', i + anchor.length)
  expect(open, `${anchor} 后没有对象字面量`).toBeGreaterThan(-1)
  let depth = 0
  let close = open
  for (; close < clean.length; close++) {
    if (clean[close] === '{') depth++
    if (clean[close] === '}') { depth--; if (depth === 0) break }
  }
  const body = clean.slice(open + 1, close)
  return [...body.matchAll(/(?:^|[,{\n])\s*(\w+)\s*:/gm)].map(x => x[1]).sort()
}

const describeGuard = available ? describe : describe.skip

describeGuard('cron 三头对齐：后端 / 契约 / 前端字段集合必须一致', () => {
  it('列表 DTO：JobDto = CronJob schema = 前端 Job interface', () => {
    expect(yamlSchema(contract, 'CronJob')).toEqual(rustStruct(be, 'JobDto'))
    expect(tsInterface(view, 'Job')).toEqual(rustStruct(be, 'JobDto'))
  })

  it('创建载荷：CreateReq = CronJobCreate schema = 新建表单', () => {
    const backend = rustStruct(be, 'CreateReq')
    expect(yamlSchema(contract, 'CronJobCreate')).toEqual(backend)
    expect(objectKeys(view, 'function defaultForm()')).toEqual(backend)
  })

  it('编辑载荷：PatchReq = CronJobPatch schema = 编辑表单', () => {
    const backend = rustStruct(be, 'PatchReq')
    expect(yamlSchema(contract, 'CronJobPatch')).toEqual(backend)
    expect(objectKeys(view, 'const editForm = ref(')).toEqual(backend)
  })
})
