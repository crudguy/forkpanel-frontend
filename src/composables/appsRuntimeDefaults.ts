/**
 * 应用表单「启动命令」的预填判据——纯函数，可在 node 环境单测。
 *
 * 默认命令的唯一事实源是后端 `/apps/catalog` 下发的 `default_exec`
 * （后端 `AppRuntime::default_exec()`）：前端**不另写一份运行时表**，
 * 否则新增运行时会静默缺默认值。这里只负责「什么时候该用它、什么时候
 * 必须让位给用户已经填的内容」。
 */
import type { AppRuntimeInfo } from '@/api/types'

/** 运行时 key → 默认启动命令；未选 / 未下发 / 空默认值一律返回空串，不抛错、不编造。 */
export function defaultExecFor(
  runtimes: readonly AppRuntimeInfo[],
  key: string | null | undefined,
): string {
  if (!key) return ''
  const d = runtimes.find(r => r.key === key)?.default_exec
  return typeof d === 'string' ? d.trim() : ''
}

/**
 * 弹窗打开（或目录刚加载完）时该显示什么：
 * - 已保存 / 已手填的内容非空 → 原样保留，默认值绝不覆盖；
 * - 空值 → 按当前运行时填默认；
 * - 未知运行时、默认命令本身为空（如 custom）→ 留空交给字段校验与后端 400。
 */
export function initialExecStart(
  saved: string | null | undefined,
  runtimes: readonly AppRuntimeInfo[],
  key: string | null | undefined,
): string {
  const own = (saved ?? '').trim()
  return own || defaultExecFor(runtimes, key)
}

/** 把值尾部的端口数字换掉，保留 `host:` 前缀与引号（`'127.0.0.1:8000'` → `'127.0.0.1:9000'`）。 */
function replacePortTail(val: string, port: number): string {
  return val.replace(/\d+(\D*)$/, (_m, trail: string) => `${port}${trail}`)
}

/**
 * 改写命令里**显式声明的监听端口**（与 `declaredExecPort` 同一套 flag，逐 token 就地替换，
 * 保留原有空白与引号）。认不出来时原样返回，绝不猜。
 */
export function rewriteDeclaredPort(cmd: string, port: number): string {
  const parts = (cmd ?? '').split(/(\s+)/) // 保留空白片段，避免 join 时把多空格压成一个
  for (let i = 0; i < parts.length; i++) {
    const tok = parts[i]
    if (!tok || /^\s+$/.test(tok)) continue
    const eq = tok.indexOf('=')
    const flag = eq > 0 ? tok.slice(0, eq) : tok
    const isFlag = PORT_FLAGS.has(flag) || flag === '-Dserver.port' || flag === '--server.port'
    if (!isFlag) continue
    if (eq > 0) {
      const inline = tok.slice(eq + 1)
      if (parsePortValue(inline) === null) return cmd
      return parts.slice(0, i).join('') + tok.slice(0, eq + 1) + replacePortTail(inline, port) + parts.slice(i + 1).join('')
    }
    // `--flag value` 形式：值是后面第一个非空白片段
    for (let j = i + 1; j < parts.length; j++) {
      if (!parts[j] || /^\s+$/.test(parts[j])) continue
      if (parsePortValue(parts[j]) === null) return cmd
      const next = [...parts]
      next[j] = replacePortTail(parts[j], port)
      return next.join('')
    }
    return cmd
  }
  return cmd
}

/**
 * 用户改了监听端口时同步命令里的端口。
 *
 * ① 命令里显式写了监听端口（`--port 3000` / `-b 127.0.0.1:8000` / `--server.port=8080`）
 *    ⇒ 以字段为准改写。否则「改端口 → 命令没跟上 → 保存被自己的端口一致性校验拦下」，
 *    用户看到的是莫名其妙的不一致报错。
 * ② 仍是 catalog 默认模板形态（含 `:<default_port>`）⇒ 只改那一段。
 * 判定只用 catalog 下发的 `default_exec` + `default_port`，前端不硬编码哪种语言带端口。
 */
export function defaultExecForPort(
  cmd: string,
  runtime: AppRuntimeInfo | null | undefined,
  port: number | null | undefined,
): string {
  if (!port || port <= 0) return cmd
  const declared = declaredExecPort(cmd)
  if (declared !== null) return declared === port ? cmd : rewriteDeclaredPort((cmd ?? '').trim(), port)
  if (!runtime) return cmd
  const d = (runtime.default_exec ?? '').trim()
  const needle = `:${runtime.default_port}`
  const parts = d.split(needle)
  if (parts.length !== 2) return cmd // 默认命令里没写端口，没什么可同步的
  // pre 带上冒号，mid 才正好是纯数字；否则会把 :8000 一起当端口
  const pre = `${parts[0]}:`
  const post = parts[1]
  const v = (cmd ?? '').trim()
  if (!v.startsWith(pre) || !v.endsWith(post)) return cmd
  const mid = v.slice(pre.length, v.length - post.length)
  if (!/^\d+$/.test(mid)) return cmd
  return `${pre}${port}${post}`
}

const PORT_FLAGS = new Set(['-b', '--bind', '--urls', '-p', '--port'])

function parsePortValue(raw: string): number | null {
  const v = raw.trim().replace(/^['"]|['"]$/g, '')
  const last = v.split(':').pop() ?? ''
  const n = Number(last)
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : null
}

/**
 * 从命令里读显式监听端口，与后端 `exec_declared_port` 同口径。
 *
 * 同时认 `--flag value` 与 `--flag=value`；只认监听参数，`DATABASE_URL=…:5432`
 * 这类无关端口不能被误判成冲突。
 */
export function declaredExecPort(cmd: string | null | undefined): number | null {
  const toks = (cmd ?? '').trim().split(/\s+/).filter(Boolean)
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i]
    const eq = tok.indexOf('=')
    const flag = eq > 0 ? tok.slice(0, eq) : tok
    const inline = eq > 0 ? tok.slice(eq + 1) : null
    if (PORT_FLAGS.has(flag)) {
      const p = inline !== null ? parsePortValue(inline) : parsePortValue(toks[i + 1] ?? '')
      if (p !== null) return p
    } else if (flag === '-Dserver.port' || flag === '--server.port') {
      const p = inline !== null ? parsePortValue(inline) : null
      if (p !== null) return p
    }
  }
  return null
}

/** 命令里写的监听端口与表单端口不一致时返回命令里的值；一致 / 没写则 null。 */
export function execPortConflict(cmd: string | null | undefined, port: number | null | undefined): number | null {
  if (!port || port <= 0) return null
  const declared = declaredExecPort(cmd)
  return declared !== null && declared !== port ? declared : null
}

/** 首个 token 是否是 shell 环境变量赋值（`KEY=value`）；是则返回 KEY。 */
export function leadingEnvAssignment(cmd: string | null | undefined): string | null {
  const first = (cmd ?? '').trim().split(/\s+/)[0] ?? ''
  const eq = first.indexOf('=')
  if (eq <= 0) return null
  const key = first.slice(0, eq)
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? key : null
}

/** 当前命令是否仍是某个自动预填值（用户改过就不再等，切换运行时不能吞掉）。 */
export function isPristineDefault(value: string | null | undefined, defaultValue: string): boolean {
  const v = (value ?? '').trim()
  const d = (defaultValue ?? '').trim()
  return !!v && !!d && v === d
}

/**
 * 切换运行时：当前值仍是空 / 上一个运行时的自动默认值时才换成新默认值；
 * 自定义命令原样保留。否则「选完运行时再改命令，手一抖换运行时」会静默丢输入。
 */
export function nextExecOnRuntimeChange(
  current: string | null | undefined,
  previousDefault: string,
  nextDefault: string,
): string {
  const cur = (current ?? '').trim()
  const base = (previousDefault ?? '').trim()
  if (!cur || isPristineDefault(cur, base)) return (nextDefault ?? '').trim()
  return current ?? ''
}
