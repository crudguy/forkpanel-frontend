import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  fmtSize, fmtKib, fmtCapPair, fmtUptime, fmtDateTime, fmtDate, fmtTime, fmtHms, fmtAgo, certLevel,
  dtInputToTs, tsToDtInput, dayStartTs, setTimeMode, fmtUtcOffset,
  NOTIF_LEVEL_LABEL, notifLevelLabel,
} from './types'

afterEach(() => { vi.useRealTimers() })

/**
 * 这些格式化函数被 20+ 个视图共用，且历史上出过「各写一份、档位不一致」的问题
 * （BackupsView 那份只到 MB，100GiB 显示成 "102400.0 MB"——旧标签）。收口到
 * types.ts 后用边界值把档位与空值行为钉死。F-21 起标签一律 IEC：1024 递进不能标 KB/MB/GB。
 */
describe('fmtCapPair', () => {
  it('紧凑格式：斜杠两侧无空格，保证 70px 副行不截断', () => {
    const gib = 1024 ** 3
    expect(fmtCapPair(8.5 * gib, 15.6 * gib)).toBe('8.5/15.6 GiB')
    expect(fmtCapPair(1.3 * 1024 ** 4, 1.8 * 1024 ** 4)).toBe('1.3/1.8 TiB')
    // 将来有人「美化」成带空格的 73.4px 版本，这条会立刻转红
    expect(fmtCapPair(8.5 * gib, 15.6 * gib)).not.toContain(' / ')
  })

  it('大容量档位：总量过 1 TiB 升档，222.8 GiB 仍留 GiB 档', () => {
    expect(fmtCapPair(152 * 1024 ** 3, 222.8 * 1024 ** 3)).toBe('152.0/222.8 GiB')
    expect(fmtCapPair(1.3 * 1024 ** 4, 1.8 * 1024 ** 4)).toBe('1.3/1.8 TiB')
    expect(fmtCapPair(512 * 1024 ** 2, 900 * 1024 ** 2)).toBe('512/900 MiB')
  })

  it('总量为 0 / 非法值给 —，不产生 NaN 或 Infinity', () => {
    expect(fmtCapPair(0, 0)).toBe('—')
    expect(fmtCapPair(1024, -1)).toBe('—')
    expect(fmtCapPair(NaN, 1024)).toBe('—')
  })
})

describe('fmtSize', () => {
  it('空值与非法值一律 —（不抛异常、不显示 NaN）', () => {
    expect(fmtSize(null)).toBe('—')
    expect(fmtSize(undefined)).toBe('—')
    expect(fmtSize(NaN)).toBe('—')
    expect(fmtSize(-1)).toBe('—')
    expect(fmtSize(Infinity)).toBe('—')
  })

  it('按 1024 分档；字节级不补小数，KiB 起保留一位；标签必须 IEC', () => {
    expect(fmtSize(0)).toBe('0 B')
    expect(fmtSize(1023)).toBe('1023 B')
    expect(fmtSize(1024)).toBe('1.0 KiB')
    expect(fmtSize(1536)).toBe('1.5 KiB')
    expect(fmtSize(1024 ** 3)).toBe('1.0 GiB')
    expect(fmtSize(1024 ** 4)).toBe('1.0 TiB')
    expect(fmtSize(1024 ** 5)).toBe('1.0 PiB')
  })

  it('超过最高档不再进位（PiB 封顶，而不是溢出成 PiBPiB）', () => {
    expect(fmtSize(1024 ** 6)).toBe('1024.0 PiB')
  })
})


/** F-21：从 AssistantView 等价搬来的 KiB 格式化。数值/小数位与旧版逐字一致，
 *  这里钉的是「8 GiB 字段在体检报告与文件大小口径下同串」。
 *  ⚠ 视图是否真的调它，行为测试挡不住，由 scripts/check-unit-format.mjs 钉接线。 */
describe('fmtKib（F-21）', () => {
  it('三档边界：KiB / MiB / GiB，标签一律 IEC', () => {
    expect(fmtKib(0)).toBe('0 KiB')
    expect(fmtKib(512)).toBe('512 KiB')
    expect(fmtKib(1023)).toBe('1023 KiB')
    expect(fmtKib(1024)).toBe('1.0 MiB')
    expect(fmtKib(1536)).toBe('1.5 MiB')
    expect(fmtKib(1024 * 1024)).toBe('1.0 GiB')
    expect(fmtKib(8 * 1024 * 1024)).toBe('8.0 GiB')
  })

  it('同一个 8 GiB 的数据，KiB 口径与字节口径给出同串单位', () => {
    expect(fmtKib(8 * 1024 * 1024)).toBe('8.0 GiB')
    expect(fmtSize(8 * 1024 ** 3)).toBe('8.0 GiB')
  })
})

/** F-21：两页共用三级精度。概览原实现等价搬来，体检报告旧 fmtUp 只到「天/小时」。 */
describe('fmtUptime（F-21）', () => {
  it('三级分档与概览原实现逐字一致', () => {
    expect(fmtUptime(0)).toBe('0 分')
    expect(fmtUptime(60)).toBe('1 分')
    expect(fmtUptime(3600)).toBe('1 小时 0 分')
    expect(fmtUptime(3 * 3600 + 12 * 60)).toBe('3 小时 12 分')
    expect(fmtUptime(5 * 86400 + 3 * 3600 + 12 * 60)).toBe('5 天 3 小时')
  })

  it('体检报告的修复落在「不足一天」：旧 fmtUp 会丢掉 12 分', () => {
    const sec = 3 * 3600 + 12 * 60
    expect(fmtUptime(sec)).toBe('3 小时 12 分')
    expect(fmtUptime(sec)).not.toBe('3 小时')
  })
})

describe('fmtDateTime / fmtDate / fmtTime', () => {
  it('空值一律 —', () => {
    expect(fmtDateTime(null)).toBe('—')
    expect(fmtDateTime(undefined)).toBe('—')
    expect(fmtDateTime(0)).toBe('—')
    expect(fmtDateTime(NaN)).toBe('—')
    expect(fmtDate(null)).toBe('—')
    expect(fmtTime(null)).toBe('—')
  })

  it('三种粒度各自成形（不断言具体时刻，避免依赖时区）', () => {
    const ts = 1760700000 // 固定 Unix 秒
    expect(fmtDateTime(ts)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(fmtDate(ts)).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(fmtTime(ts)).toMatch(/^\d{2}:\d{2}$/)
  })
})

/**
 * 时区模式。**UTC 分支此前零覆盖**：旧用例只断言形状（`/^\d{4}-…/`），`ymdhmi`
 * 里的 getUTC* 写错（漏 +1 月、混用 getHours）也全绿。而 UTC 恰恰是唯一能做
 * 精确断言、不受运行机时区影响的模式，必须精确钉住。
 * timeMode 是模块级 ref，用例之间会互相污染——每条用例结束都要还原 local。
 */
describe('时区模式', () => {
  const TS = 1792240800        // 2026-10-17 12:40:00 UTC
  const DT = 1791036300        // 2026-10-03 14:05:00 UTC
  afterEach(() => setTimeMode('local'))

  it('UTC 模式按 UTC 精确渲染（含秒级）', () => {
    setTimeMode('utc')
    expect(fmtDateTime(TS)).toBe('2026-10-17 12:40')
    expect(fmtDate(TS)).toBe('2026-10-17')
    expect(fmtTime(TS)).toBe('12:40')
    expect(fmtHms(TS)).toBe('12:40:00')
  })

  it('切换只改渲染口径、可逆：回到本地后输出与切换前逐字相同', () => {
    const before = fmtDateTime(TS)          // 默认 local
    setTimeMode('utc')
    expect(fmtDateTime(TS)).toBe('2026-10-17 12:40')
    setTimeMode('local')
    expect(fmtDateTime(TS)).toBe(before)    // 无残留状态
  })

  it('datetime-local 按显示时区解析：UTC 模式值即 UTC 墙上时间', () => {
    setTimeMode('utc')
    expect(dtInputToTs('2026-10-03T14:05')).toBe(DT)
    expect(tsToDtInput(DT)).toBe('2026-10-03T14:05')
  })

  it('两种模式的解析差恰为本机时区偏移（抓「UTC 分支漏补 Z」）', () => {
    setTimeMode('utc')
    const u = dtInputToTs('2026-10-03T14:05')!
    setTimeMode('local')
    const l = dtInputToTs('2026-10-03T14:05')!
    // offset 是「UTC − 本地」的分钟数（东八区 = -480）：同一串 14:05，本地解析出的
    // 绝对时刻比 UTC 解析早 8 小时，故 l − u = offset*60（东八区 = -28800 秒）。
    // 若 UTC 分支漏补 `Z`，两个值会相等 ⇒ 差 0，与 offset*60 不符（非 UTC 机器必红）。
    expect(l - u).toBe(new Date('2026-10-03T14:05').getTimezoneOffset() * 60)
  })

  it('datetime-local 往返恒等（输入框取值都不带秒，故取整分钟）', () => {
    for (const m of ['utc', 'local'] as const) {
      setTimeMode(m)
      for (const ts of [DT, TS, 1760700000]) expect(dtInputToTs(tsToDtInput(ts))).toBe(ts)
    }
  })

  it('空/非法输入返回 undefined（不参与下传，不产生 NaN 查询）', () => {
    expect(dtInputToTs('')).toBeUndefined()
    expect(dtInputToTs('不是时间')).toBeUndefined()
    expect(tsToDtInput(NaN)).toBe('')
  })

  it('dayStartTs 取当前显示时区的当日零点（UTC 与本地各算各的）', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-17T12:40:00Z'))
    setTimeMode('utc')
    expect(dayStartTs(0)).toBe(Date.UTC(2026, 9, 17) / 1000)
    expect(dayStartTs(1)).toBe(Date.UTC(2026, 9, 16) / 1000)
    // 本地零点：不写死日期（UTC+14/-12 会跨日），只验「是当天零点且不晚于现在」
    setTimeMode('local')
    const s = dayStartTs(0)
    const d = new Date(s * 1000)
    expect([d.getHours(), d.getMinutes(), d.getSeconds()]).toEqual([0, 0, 0])
    const now = Math.floor(Date.now() / 1000)
    expect(now - s).toBeGreaterThanOrEqual(0)
    expect(now - s).toBeLessThan(86400)
  })
})

/**
 * 服务器时区提示里的偏移格式化。判据取三类真实存在的时区形状：整小时（东八区）、
 * 负偏移（美东）、半小时（印度）、45 分钟（尼泊尔）——用 floor 取分钟而漏了
 * `% 3600` 的写法只会在后两类上错，只测东八区挡不住。
 */
describe('fmtUtcOffset', () => {
  it('整小时与负偏移', () => {
    expect(fmtUtcOffset(0)).toBe('UTC+00:00')
    expect(fmtUtcOffset(28800)).toBe('UTC+08:00')
    expect(fmtUtcOffset(-18000)).toBe('UTC-05:00')
  })

  it('半小时与 45 分钟时区（只按整小时算会在这两类上错）', () => {
    expect(fmtUtcOffset(19800)).toBe('UTC+05:30')
    expect(fmtUtcOffset(20700)).toBe('UTC+05:45')
    expect(fmtUtcOffset(-12600)).toBe('UTC-03:30')
  })

  it('非有限值退化为 UTC，不产出 NaN', () => {
    expect(fmtUtcOffset(NaN)).toBe('UTC')
    expect(fmtUtcOffset(Infinity)).toBe('UTC')
  })
})

describe('fmtAgo', () => {
  it('假时钟钉住相对时间，避免依赖运行时刻造成偶发', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-17T12:00:00Z'))
    const now = Math.floor(Date.now() / 1000)
    expect(fmtAgo(null)).toBe('—')
    expect(fmtAgo(now - 30)).toBe('刚刚')
    expect(fmtAgo(now - 90)).toBe('1 分钟前')
    expect(fmtAgo(now - 3600 * 3)).toBe('3 小时前')
    expect(fmtAgo(now - 86400 * 2)).toBe('2 天前')
    // 未来时间（定时任务）给绝对值，而不是难懂的「-1 小时前」
    expect(fmtAgo(now + 3600)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  })
})

/**
 * `certLevel`：证书剩余天数 → 文本着色类。CertsView 与站点编辑弹窗共用同一份，
 * 这里把档位边界钉死——否则「改了一处阈值」会表现成两个页面颜色不一致。
 */
describe('certLevel', () => {
  it('未知剩余天数（null）走中性 dim，不染绿也不染红', () => {
    expect(certLevel(null)).toBe('dim')
  })

  it('档位边界：>30 为 ok，30 起转 warn，7 起仍是 warn，<7 为 bad', () => {
    expect(certLevel(31)).toBe('ok')
    expect(certLevel(90)).toBe('ok')
    // ⚠️ 边界本身：刚好 30 天不算 ok（留一天余量给续期窗口）
    expect(certLevel(30)).toBe('warn')
    expect(certLevel(7)).toBe('warn')
    expect(certLevel(6)).toBe('bad')
    expect(certLevel(0)).toBe('bad')
    // 已过期（后端可能给负值）同样按最紧急处理，而不是落进某个中间档
    expect(certLevel(-1)).toBe('bad')
  })
})

/**
 * 通知级别词表必须与 openapi 的 `Notification.level`（info/warn/crit）逐项一致。
 *
 * 历史 bug：这里写的是 info/warn/error，后端落库是 crit —— `crit` 在界面上
 * 原样显示成英文，而后端一处 `level:"error"` 又被静默降级成 warn。两边都不报错，
 * 只有用户看到「警告/ crit」这种半中半英的错级别。后端已改成编译期枚举，
 * 前端这侧用 `Record<NotifLevel,string>` + 本用例把词表钉住。
 */
describe('通知级别词表', () => {
  it('三个契约值都有中文，不多不少', () => {
    expect(Object.keys(NOTIF_LEVEL_LABEL).sort()).toEqual(['crit', 'info', 'warn'])
    expect(notifLevelLabel('info')).toBe('信息')
    expect(notifLevelLabel('warn')).toBe('警告')
    expect(notifLevelLabel('crit')).toBe('错误')
  })

  it('空值给破折号，未知值回退原值（不静默吞掉）', () => {
    expect(notifLevelLabel(null)).toBe('—')
    expect(notifLevelLabel(undefined)).toBe('—')
    expect(notifLevelLabel('')).toBe('—')
    expect(notifLevelLabel('legacy')).toBe('legacy')
    // 原型链上的键不能被当成级别（否则界面上会渲染出函数源码）
    expect(notifLevelLabel('toString')).toBe('toString')
    expect(notifLevelLabel('constructor')).toBe('constructor')
  })
})
