import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 前端 src 根（本文件在 src/composables/ 下）。 */
const SRC = fileURLToPath(new URL('../../src', import.meta.url))

/**
 * 剔掉注释后再扫——否则注释里举的反例（`split(/[,\s]+/)...`）会被守卫自己扫到，
 * 于是这条守卫变成恒红的噪音（门禁被自己的注释绊倒，同类坑见后端源码守卫）。
 */
function stripComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(l => { const i = l.indexOf('//'); return i >= 0 ? l.slice(0, i) : l })
    .join('\n')
}

function scanSourceFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (extname(e.name) === '.ts' || extname(e.name) === '.vue') out.push(p)
    }
  }
  walk(root)
  return out
}

/**
 * 内联的 IP 归一表达式：`.split(/[,\s]+/).filter(Boolean).join(',')`
 *
 * ⚠ 源码里 `[,\s]` 是**字面的反斜杠 + s 两个字符**，正则里必须写成 `\\s`；
 * 写成 `\s` 就成了「空白字符类」，一条也匹配不上 —— 这个错误正是被下面
 * "定义处恰好一处"那条断言当场抓住的（否则守卫会静默空转，还显得很绿）。
 */
const INLINE_IP = /\.split\(\/\[,\\s\]\+\/\)\.filter\(Boolean\)\.join\(','\)/

function collectInlineIps(root: string): string[] {
  const hits: string[] = []
  for (const f of scanSourceFiles(root)) {
    stripComments(readFileSync(f, 'utf8')).split('\n').forEach((line, i) => {
      if (INLINE_IP.test(line)) hits.push(`${relative(root, f)}:${i + 1}`)
    })
  }
  return hits
}

describe('单一事实源守卫：IP 提交口径不得有第二份实现', () => {
  // 抽公共函数只完成一半——没人盯着的话，下一个需要 IP 归一的页面会顺手内联一段
  // `split(/[,\s]+/).filter(Boolean).join(',')`，于是又变成两份。到那时改口径
  // （比如要支持 IPv6 的冒号）必然只改一处，另一页的 IP 名单静默失效。
  // 这类「同一约束落在两处」的漂移，只能靠扫全源码来钉（单测测不到别的文件的写法）。
  it('★ 除定义处外，src/ 下不得再出现内联的 IP 归一表达式', () => {
    const hits = collectInlineIps(SRC)
    expect(hits.filter(h => !h.startsWith('composables/siteWaf.ts'))).toEqual([])
  })

  it('★ 定义处恰好一处（连它一起删了也要红，否则守卫会空转）', () => {
    const hits = collectInlineIps(SRC).filter(h => h.startsWith('composables/siteWaf.ts'))
    expect(hits.length).toBe(1)
  })

  it('活性自检：守卫扫过足够多的文件（扫不到东西＝没在守）', () => {
    expect(scanSourceFiles(SRC).length).toBeGreaterThan(50)
  })
})
