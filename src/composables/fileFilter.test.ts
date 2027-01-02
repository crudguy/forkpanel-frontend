import { describe, it, expect } from 'vitest'
import { filterEntries, filterHint, isHiddenEntry, matchesQuery, normalizeQuery, sortEntries, type FilterableEntry, type SortableEntry } from './fileFilter'

const mk = (name: string, kind = 'file'): FilterableEntry => ({ name, kind, sensitive: false })

const ENTRIES: FilterableEntry[] = [
  mk('boot', 'dir'),
  mk('etc', 'dir'),
  mk('README.md'),
  mk('deploy.sh'),
  mk('Dockerfile'),
]

describe('normalizeQuery', () => {
  it('trim + 小写', () => {
    expect(normalizeQuery('  DockerFILE  ')).toBe('dockerfile')
  })
  it('纯空白规范化为空串（= 不过滤）', () => {
    expect(normalizeQuery('   ')).toBe('')
    expect(normalizeQuery('\t\n')).toBe('')
  })
})

describe('filterEntries', () => {
  it('空查询返回入参本身（引用相等，供调用方判「无过滤」）', () => {
    expect(filterEntries(ENTRIES, '')).toBe(ENTRIES)
    expect(filterEntries(ENTRIES, '   ')).toBe(ENTRIES)
  })

  it('大小写不敏感的子串匹配', () => {
    const r = filterEntries(ENTRIES, 'docker')
    expect(r.map((e) => e.name)).toEqual(['Dockerfile'])
  })

  it('中段子串也能命中（不是前缀匹配）', () => {
    const r = filterEntries(ENTRIES, 'eadm')
    expect(r.map((e) => e.name)).toEqual(['README.md'])
  })

  it('多命中时保持原顺序（只筛选、不排序）', () => {
    // 原顺序：boot(d) etc(d) README deploy Dockerfile
    const r = filterEntries(ENTRIES, 'e')
    expect(r.map((e) => e.name)).toEqual(['etc', 'README.md', 'deploy.sh', 'Dockerfile'])
  })

  it('目录也被匹配（不区分 kind）', () => {
    const r = filterEntries(ENTRIES, 'bo')
    expect(r.map((e) => e.name)).toEqual(['boot'])
  })

  it('无命中返回空数组', () => {
    expect(filterEntries(ENTRIES, 'zzz')).toEqual([])
  })

  it('不修改入参', () => {
    const before = ENTRIES.map((e) => e.name)
    filterEntries(ENTRIES, 'e')
    expect(ENTRIES.map((e) => e.name)).toEqual(before)
  })
})

describe('filterHint', () => {
  it('无查询时不提示', () => {
    expect(filterHint(5, 5, '')).toBe('')
    expect(filterHint(5, 5, '  ')).toBe('')
  })

  it('0 命中给出「没有匹配」，而不是报筛掉多少', () => {
    expect(filterHint(24, 0, 'zzz')).toBe('没有匹配「zzz」的文件或文件夹')
  })

  it('全部命中如实说「全部匹配」', () => {
    expect(filterHint(3, 3, 'e')).toBe('共 3 项，全部匹配')
  })

  it('部分命中给出 显示/总数（用户要知道被筛掉了多少）', () => {
    expect(filterHint(24, 3, ' conf ')).toBe('已按「conf」筛选：显示 3 / 24 项')
  })
})

describe('matchesQuery — 单个名称的匹配判定（第二个消费者：上传后判断是否被筛掉）', () => {
  it('子串命中，大小写不敏感', () => {
    expect(matchesQuery('README.md', 'read')).toBe(true)
    expect(matchesQuery('README.md', 'READ')).toBe(true)
  })

  it('不匹配返回 false', () => {
    expect(matchesQuery('zzz.txt', 'dev')).toBe(false)
  })

  it('空查询 / 纯空白视为「全部匹配」', () => {
    expect(matchesQuery('anything', '')).toBe(true)
    expect(matchesQuery('anything', '   ')).toBe(true)
  })

  it('首尾空白会被 trim（从别处粘贴的查询串）', () => {
    expect(matchesQuery('deploy.sh', '  depl  ')).toBe(true)
  })

  it('⭐ 与 filterEntries 的判定必须一致（同一规则不允许两份）', () => {
    for (const e of ENTRIES) {
      for (const q of ['e', 'D', 'zzz', '', 'read']) {
        expect(matchesQuery(e.name, q)).toBe(filterEntries([e], q).length === 1)
      }
    }
  })
})

describe('isHiddenEntry — 点开头即隐藏项（仅视觉弱化）', () => {
  it('点开头为隐藏项，其余不是', () => {
    expect(isHiddenEntry({ name: '.env' })).toBe(true)
    expect(isHiddenEntry({ name: '.git' })).toBe(true)
    expect(isHiddenEntry({ name: 'a.b' })).toBe(false)
    expect(isHiddenEntry({ name: 'empty' })).toBe(false)
  })
})

describe('sortEntries — 目录恒在前，方向只反转组内', () => {
  const rows: SortableEntry[] = [
    { name: 'b.txt', kind: 'file', sensitive: false, size: 20, modified: 200 },
    { name: 'zdir', kind: 'dir', sensitive: false, size: 0, modified: 0 },
    { name: 'a.txt', kind: 'file', sensitive: false, size: 10, modified: 100 },
    { name: 'adir', kind: 'dir', sensitive: false, size: 0, modified: 0 },
  ]
  it('名称升序：目录在前，各自组内按名', () => {
    expect(sortEntries(rows, 'name', 'asc').map((e) => e.name))
      .toEqual(['adir', 'zdir', 'a.txt', 'b.txt'])
  })
  it('名称降序：目录仍在文件之前，只反转组内', () => {
    expect(sortEntries(rows, 'name', 'desc').map((e) => e.name))
      .toEqual(['zdir', 'adir', 'b.txt', 'a.txt'])
  })
  it('按大小 / 时间排序：方向只影响文件组内顺序', () => {
    expect(sortEntries(rows, 'size', 'desc').map((e) => e.name))
      .toEqual(['zdir', 'adir', 'b.txt', 'a.txt'])
    expect(sortEntries(rows, 'modified', 'desc').map((e) => e.name))
      .toEqual(['zdir', 'adir', 'b.txt', 'a.txt'])
  })
  it('不修改入参数组（返回新数组）', () => {
    const before = rows.map((e) => e.name)
    sortEntries(rows, 'name', 'desc')
    expect(rows.map((e) => e.name)).toEqual(before)
  })
})
