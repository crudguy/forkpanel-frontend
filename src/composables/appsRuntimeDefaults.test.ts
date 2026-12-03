import { describe, it, expect } from 'vitest'
import type { AppRuntimeInfo } from '@/api/types'
import {
  defaultExecFor, initialExecStart, isPristineDefault, nextExecOnRuntimeChange,
} from './appsRuntimeDefaults'

const rt = (key: string, default_exec: string): AppRuntimeInfo => ({
  key, label: key, default_port: 3000, runtime_pkg: null, default_exec,
  typical: '', purpose: '', choose_when: '', build_hint: '',
})

/** 后端 `AppRuntime::default_exec()` 的现口径；前端只转发 catalog，不另建语言表。 */
const EXPECTED: Record<string, string> = {
  node: 'node server.js',
  go: 'app',
  rust: 'app',
  java: 'java -jar app.jar',
  python: 'gunicorn app:app -b 127.0.0.1:8000',
  dotnet: 'dotnet App.dll',
  php: 'php-fpm -F -y /etc/php/8.4/fpm/php-fpm.conf',
  custom: '',
}
const CATALOG: AppRuntimeInfo[] = Object.entries(EXPECTED).map(([key, cmd]) => rt(key, cmd))

describe('默认启动命令映射（取自后端 catalog）', () => {
  it('每个已支持运行时都有对应默认值，空集与漏配都会红', () => {
    expect(CATALOG).toHaveLength(8) // 防夹具写空导致下面循环恒真
    for (const [key, cmd] of Object.entries(EXPECTED)) {
      expect(defaultExecFor(CATALOG, key), `${key} 默认值不符`).toBe(cmd)
    }
  })

  it('未选 / 未下发 / 空默认值都回退空串，不抛错也不编造命令', () => {
    expect(defaultExecFor(CATALOG, '')).toBe('')
    expect(defaultExecFor(CATALOG, null)).toBe('')
    expect(defaultExecFor(CATALOG, 'cobol')).toBe('')
    expect(defaultExecFor([], 'node')).toBe('')
    expect(defaultExecFor(CATALOG, 'custom')).toBe('')
    expect(defaultExecFor([rt('node', '')], 'node')).toBe('')
  })
})

describe('打开表单时的预填判据', () => {
  it('已保存的自定义命令优先，默认值绝不覆盖', () => {
    expect(initialExecStart('node dist/main.js --port 3001', CATALOG, 'node'))
      .toBe('node dist/main.js --port 3001')
    expect(initialExecStart('/opt/app/server', CATALOG, 'python')).toBe('/opt/app/server')
  })

  it('空值按运行时填默认；未知运行时与 custom 保持空', () => {
    for (const empty of ['', '   ', null, undefined]) {
      expect(initialExecStart(empty, CATALOG, 'node')).toBe('node server.js')
    }
    expect(initialExecStart('', CATALOG, 'cobol')).toBe('')
    expect(initialExecStart('', CATALOG, 'custom')).toBe('')
    expect(initialExecStart('', CATALOG, '')).toBe('')
    expect(initialExecStart('', [], 'node')).toBe('')
  })

  it('未知运行时但已有命令时原样保留', () => {
    expect(initialExecStart('python main.py', CATALOG, 'cobol')).toBe('python main.py')
  })
})

describe('切换运行时不吞用户内容', () => {
  it('仍是自动预填值时换成新默认值', () => {
    expect(nextExecOnRuntimeChange('node server.js', 'node server.js', 'gunicorn app:app'))
      .toBe('gunicorn app:app')
    expect(nextExecOnRuntimeChange('', 'node server.js', 'app')).toBe('app')
    expect(nextExecOnRuntimeChange('   ', '', 'app')).toBe('app')
  })

  it('用户改过的命令一律保留，包括切到未知运行时', () => {
    const custom = 'node /opt/blog/dist/main.js'
    expect(nextExecOnRuntimeChange(custom, 'node server.js', 'gunicorn app:app')).toBe(custom)
    expect(nextExecOnRuntimeChange(custom, 'node server.js', '')).toBe(custom)
    // 自定义运行时默认命令为空，不能把用户填的东西当"默认值"清掉
    expect(nextExecOnRuntimeChange(custom, '', 'app')).toBe(custom)
  })

  it('预填值换成未知运行时后清空，不留与运行时不符的命令', () => {
    expect(nextExecOnRuntimeChange('node server.js', 'node server.js', '')).toBe('')
  })

  it('基线判定：空值不算预填；相同内容才算', () => {
    expect(isPristineDefault('node server.js', 'node server.js')).toBe(true)
    expect(isPristineDefault(' node server.js ', 'node server.js')).toBe(true)
    expect(isPristineDefault('node server.js --port 3000', 'node server.js')).toBe(false)
    expect(isPristineDefault('', '')).toBe(false)
    expect(isPristineDefault('app', '')).toBe(false)
  })
})
