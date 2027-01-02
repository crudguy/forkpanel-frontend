// @vitest-environment node
/**
 * 日志行模型与窗口计算（logRows）。
 *
 * 钉住两件在视图里不容易看见、但直接决定流畅度的事：
 * - 窗口行数有硬上限：2 万行时渲染的行数只与视口有关，与总行数无关；
 * - 追加走增量：实时跟随的每条 SSE 只改尾部一行，不得整表重建（rebuild 计数不变、
 *   已有行对象原样保留）。这两点断了不会有任何报错，只会表现为"用久了就卡"。
 */
import { describe, it, expect } from 'vitest'
import {
  createLogRowStore, logWindow, MAX_WINDOW_ROWS, VIEWPORT_FALLBACK_PX,
  type LogRowLine, type LogRowStore,
} from './logRows'

function line(uid: number, text = `line ${uid}`): LogRowLine {
  return { uid, ts: 1_700_000_000 + uid, level: 'info', text }
}

/** 给 store.rebuild 套一层计数器：生产代码不带测试专用字段 */
function countRebuilds(store: LogRowStore) {
  let n = 0
  const rebuild = store.rebuild
  store.rebuild = (lines) => { n += 1; rebuild(lines) }
  return () => n
}

const noFold = { fold: () => false, expanded: () => new Set<number>() }

describe('logWindow · 只渲染可视区附近的行', () => {
  it('2 万行滚到中部：窗口行数远小于总行数，上下都留占位', () => {
    const win = logWindow({
      rowCount: 20000,
      scrollTop: 20000 / 2 * 19,
      viewportHeight: 600,
      rowHeight: 19,
      measured: () => 0,
    })

    expect(win.start).toBeGreaterThan(0)
    expect(win.end - win.start).toBeLessThan(100)
    expect(win.end - win.start).toBeLessThanOrEqual(MAX_WINDOW_ROWS)
    expect(win.padTop).toBeGreaterThan(0)
    expect(win.padBottom).toBeGreaterThan(0)
  })

  it('视口取不到（尚未布局）时退化成固定一屏，窗口边界仍然合法', () => {
    const win = logWindow({ rowCount: 20000, scrollTop: 0, viewportHeight: 0, rowHeight: 0 })
    const rowsPerScreen = Math.ceil(VIEWPORT_FALLBACK_PX / 19)
    expect(win.start).toBe(0)
    expect(win.end).toBeGreaterThanOrEqual(rowsPerScreen)
    expect(win.end).toBeLessThan(MAX_WINDOW_ROWS)
    expect(win.padTop).toBe(0)
  })

  it('贴底（实时跟随）：窗口落在尾部，底部无占位，追加后仍在尾部', () => {
    const base = { rowCount: 5000, viewportHeight: 600, rowHeight: 19, pinned: true }

    const win = logWindow({ ...base, scrollTop: 0 })
    expect(win.end).toBe(5000)
    expect(win.start).toBeGreaterThan(4000)
    expect(win.padBottom).toBe(0)

    const after = logWindow({ ...base, rowCount: 5001, scrollTop: 0 })
    expect(after.end).toBe(5001)
    expect(after.start).toBe(win.start + 1)
  })

  it('软换行的实测行高参与定位：高行占更多空间，窗口随之减少', () => {
    // 每行都是 3 倍行高，一屏能放下的行数只有 1/3
    const tall = logWindow({
      rowCount: 5000, scrollTop: 0, viewportHeight: 600, rowHeight: 19,
      measured: () => 57,
    })
    const flat = logWindow({ rowCount: 5000, scrollTop: 0, viewportHeight: 600, rowHeight: 19 })
    expect(tall.end - tall.start).toBeLessThan((flat.end - flat.start) / 2)
    expect(tall.padBottom).toBe(57 * (5000 - tall.end))
  })

  it('空列表 / 非法度量不炸：返回空窗口', () => {
    expect(logWindow({ rowCount: 0, scrollTop: 10, viewportHeight: 600, rowHeight: 19 }))
      .toEqual({ start: 0, end: 0, padTop: 0, padBottom: 0 })
    expect(logWindow({
      rowCount: 100, scrollTop: Number.NaN, viewportHeight: Number.NaN, rowHeight: Number.NaN,
    }).end).toBeGreaterThan(0)
  })
})

describe('createLogRowStore · 追加走增量而不是全量重建', () => {
  it('重建 2 万行后再追加 1000 行：一次 rebuild 都不再发生，已有行对象原样保留', () => {
    const store = createLogRowStore(noFold)
    const rebuilds = countRebuilds(store)
    store.rebuild(Array.from({ length: 20000 }, (_, i) => line(i)))
    expect(rebuilds()).toBe(1)

    const head = store.rows[0]
    for (let i = 20000; i < 21000; i += 1) store.append(line(i))

    expect(rebuilds()).toBe(1) // 追加路径没有触发整表重建
    expect(store.rows.length).toBe(21000)
    expect(store.rows[0]).toBe(head) // 头部行对象未被重建
  })

  it('折叠开启：相邻同文本只加计数不新增行，换文本才新起一行', () => {
    const store = createLogRowStore({ fold: () => true, expanded: () => new Set<number>() })
    store.rebuild([line(1, 'same')])
    store.append(line(2, 'same'))
    store.append(line(3, 'same'))
    expect(store.rows.length).toBe(1)
    expect(store.rows[0].repeat).toBe(3)
    expect(store.rows[0].collapsed).toBe(true)

    store.append(line(4, 'other'))
    expect(store.rows.length).toBe(2)
    expect(store.rows[1].line.uid).toBe(4)
  })

  it('已展开的重复分组：追加同文本照常新增一行（与重建口径一致）', () => {
    const expanded = new Set<number>([1])
    const store = createLogRowStore({ fold: () => true, expanded: () => expanded })
    store.rebuild([line(1, 'same')])
    store.append(line(2, 'same'))
    expect(store.rows.map(r => r.line.uid)).toEqual([1, 2])
    expect(store.rows[0].repeat).toBe(2)
    expect(store.rows[0].collapsed).toBe(false)
  })

  it('trimHead 按行数裁剪：折叠分组按组内行数计，只裁到一半时减少计数', () => {
    const store = createLogRowStore({ fold: () => true, expanded: () => new Set<number>() })
    store.rebuild([line(1, 'a'), line(2, 'a'), line(3, 'a'), line(4, 'b')])
    expect(store.rows.length).toBe(2)

    store.trimHead(1)
    expect(store.rows[0].repeat).toBe(2)
    expect(store.rows[0].line.uid).toBe(1)

    store.trimHead(2) // 把剩下的 2 行整组裁掉
    expect(store.rows.length).toBe(1)
    expect(store.rows[0].line.uid).toBe(4)
  })
})
