import { describe, it, expect } from 'vitest'
import { withQuery } from './query'

describe('withQuery', () => {
  it('没有有效参数时原样返回路径', () => {
    expect(withQuery('/api/v1/tasks', {})).toBe('/api/v1/tasks')
    expect(withQuery('/api/v1/tasks', { state: undefined, limit: null, ip: '' }))
      .toBe('/api/v1/tasks')
  })

  it('拼接并编码参数', () => {
    expect(withQuery('/api/v1/logs/stream', { source: 'nginx error', filter: 'a&b' }))
      .toBe('/api/v1/logs/stream?source=nginx+error&filter=a%26b')
  })

  it('0 与 false 是有效值，不能被判真过滤掉', () => {
    expect(withQuery('/api/v1/tasks', { limit: 0, enabled: false }))
      .toBe('/api/v1/tasks?limit=0&enabled=false')
  })
})
