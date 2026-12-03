import { describe, it, expect } from 'vitest'
import type { AppRuntimeInfo } from '@/api/types'
import {
  declaredExecPort, defaultExecFor, defaultExecForPort, execPortConflict,
  initialExecStart, isPristineDefault, leadingEnvAssignment, nextExecOnRuntimeChange,
  rewriteDeclaredPort,
} from './appsRuntimeDefaults'

const PORTS: Record<string, number> = {
  node: 3000, go: 8080, rust: 8080, java: 8081,
  python: 8000, dotnet: 5000, php: 9000, custom: 0,
}
const rt = (key: string, default_exec: string): AppRuntimeInfo => ({
  key, label: key, default_port: PORTS[key] ?? 3000, runtime_pkg: null, default_exec,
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

describe('监听端口变化时同步命令里的端口', () => {
  const py = CATALOG.find(r => r.key === 'python')!
  const node = CATALOG.find(r => r.key === 'node')!
  const java = CATALOG.find(r => r.key === 'java')!

  it('默认模板里的端口跟着字段走', () => {
    expect(defaultExecForPort('gunicorn app:app -b 127.0.0.1:8000', py, 9000))
      .toBe('gunicorn app:app -b 127.0.0.1:9000')
    // 连续改端口也能继续同步
    expect(defaultExecForPort('gunicorn app:app -b 127.0.0.1:9000', py, 9100))
      .toBe('gunicorn app:app -b 127.0.0.1:9100')
  })

  // 反例钉住的是「改端口 → 命令没跟上 → 保存被自己的端口一致性校验拦下」这条死路：
  // 用户改了端口字段却收到「命令里的端口不一致」，而命令是他自己没动过的。
  it('命令里显式写了监听端口时也以字段为准改写', () => {
    expect(defaultExecForPort('node server.js --port 3000', node, 4000))
      .toBe('node server.js --port 4000')
    expect(defaultExecForPort('node server.js --port=3000', node, 4000))
      .toBe('node server.js --port=4000')
    expect(defaultExecForPort('java -Dserver.port=8081 -jar app.jar', java, 9091))
      .toBe('java -Dserver.port=9091 -jar app.jar')
    expect(defaultExecForPort('java -jar app.jar --server.port=8081', java, 9091))
      .toBe('java -jar app.jar --server.port=9091')
    // 引号与 host 前缀原样保留
    expect(defaultExecForPort("gunicorn app:app -b '127.0.0.1:8000'", py, 9000))
      .toBe("gunicorn app:app -b '127.0.0.1:9000'")
    // 端口已一致时不动（避免无谓改写触发 oninput 之类的副作用）
    expect(defaultExecForPort('node server.js --port 4000', node, 4000))
      .toBe('node server.js --port 4000')
  })

  it('没写端口的命令、未选运行时都不动', () => {
    expect(defaultExecForPort('node server.js', node, 4000)).toBe('node server.js')
    expect(defaultExecForPort('node server.js', null, 4000)).toBe('node server.js')
    expect(defaultExecForPort('node server.js', CATALOG.find(r => r.key === 'custom')!, 4000))
      .toBe('node server.js')
  })
})

describe('改写显式端口（就地替换，不重排命令）', () => {
  it('保留空白、引号与其他参数', () => {
    expect(rewriteDeclaredPort('node  server.js   --port  3000', 4000))
      .toBe('node  server.js   --port  4000')
    expect(rewriteDeclaredPort('dotnet App.dll --urls=http://0.0.0.0:5000', 6000))
      .toBe('dotnet App.dll --urls=http://0.0.0.0:6000')
    expect(rewriteDeclaredPort('gunicorn app:app -b 0.0.0.0:8000 --workers 4', 9000))
      .toBe('gunicorn app:app -b 0.0.0.0:9000 --workers 4')
  })

  it('认不出端口时原样返回，不猜', () => {
    expect(rewriteDeclaredPort('node server.js', 4000)).toBe('node server.js')
    expect(rewriteDeclaredPort('node server.js --port', 4000)).toBe('node server.js --port')
    expect(rewriteDeclaredPort('node server.js --port abc', 4000)).toBe('node server.js --port abc')
  })
})

describe('端口与命令一致性（提交前拦截，与后端同口径）', () => {
  it('识别常见监听参数的空格与等号两种写法', () => {
    expect(declaredExecPort('gunicorn app:app -b 127.0.0.1:8000')).toBe(8000)
    expect(declaredExecPort('node server.js --port 3000')).toBe(3000)
    expect(declaredExecPort('node server.js --port=3100')).toBe(3100)
    expect(declaredExecPort('gunicorn app:app --bind=127.0.0.1:8100')).toBe(8100)
    expect(declaredExecPort('dotnet App.dll --urls=http://0.0.0.0:5100')).toBe(5100)
    expect(declaredExecPort('uvicorn app:app -p 8200')).toBe(8200)
    expect(declaredExecPort('java -Dserver.port=8082 -jar app.jar')).toBe(8082)
    expect(declaredExecPort('java -jar app.jar --server.port=8083')).toBe(8083)
  })

  it('无关端口与无端口命令不误判', () => {
    expect(declaredExecPort('java -jar app.jar')).toBeNull()
    expect(declaredExecPort('env DATABASE_URL=postgres://db:5432/app node server.js')).toBeNull()
    expect(declaredExecPort('node server.js --max-requests 1000')).toBeNull()
  })

  it('命令端口与表单端口不一致才报冲突', () => {
    expect(execPortConflict('gunicorn app:app -b 127.0.0.1:8000', 8000)).toBeNull()
    expect(execPortConflict('gunicorn app:app -b 127.0.0.1:8000', 9000)).toBe(8000)
    expect(execPortConflict('node server.js', 3000)).toBeNull()
    expect(execPortConflict('node server.js --port 3000', null)).toBeNull()
  })

  it('只拒绝真正的环境变量赋值前缀，不误伤参数里的等号', () => {
    expect(leadingEnvAssignment('PORT=3000 node server.js')).toBe('PORT')
    expect(leadingEnvAssignment('  _FOO=1 ./app')).toBe('_FOO')
    expect(leadingEnvAssignment('node server.js --port=3000')).toBeNull()
    expect(leadingEnvAssignment('java -Dserver.port=8080 -jar app.jar')).toBeNull()
    expect(leadingEnvAssignment('1FOO=bar ./app')).toBeNull()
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
