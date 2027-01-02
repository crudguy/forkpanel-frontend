/**
 * 备份页纯逻辑（表单默认值 / 远端载荷 / 结果配色）。
 *
 * 这些是「新建 / 编辑 / 远端副本」共用的口径：凭据省略语义错了会让用户每次改
 * URL 都顺手抹掉已存密码；s3 → webdav 残留字段会把两套配置混在一起。
 */
import { describe, it, expect } from 'vitest'
import { newPlanForm, remotePayload, resultClass } from './backupModel'
import type { RemoteConfig } from '@/api/types'

function remote(over: Partial<RemoteConfig> = {}): RemoteConfig {
  return {
    kind: '', url: '', bucket: '', prefix: '', region: '', user: '', secret: '',
    ...over,
  }
}

describe('newPlanForm：新建计划的初始值', () => {
  it('默认 panel / plans / 7 份 / 加密开启 / 远端关闭', () => {
    const f = newPlanForm()
    expect(f.kind).toBe('panel')
    expect(f.target).toBe('panel')
    expect(f.dest_dir).toBe('plans')
    expect(f.cron_expr).toBe('')
    expect(f.keep_count).toBe(7)
    expect(f.encrypt).toBe(true)
    expect(f.remote.kind).toBe('')
  })

  it('每次都是全新对象：上一轮输入 / 远端配置不会串到下一次', () => {
    const a = newPlanForm()
    const b = newPlanForm()
    expect(a).not.toBe(b)
    expect(a.remote).not.toBe(b.remote)
    a.target = 'my-site'
    a.remote.url = 'https://dav.example.com'
    expect(b.target).toBe('panel')
    expect(b.remote.url).toBe('')
  })
})

describe('remotePayload：表单 → 请求体（凭据三态）', () => {
  it('kind 为空：只发 remote_kind=none，不携带任何残留字段', () => {
    expect(remotePayload(remote({ url: 'https://old', user: 'u', secret: 's' }))).toEqual({
      remote_kind: 'none',
    })
  })

  it('webdav：带上 url / user，s3 专属的 bucket/prefix/region 显式置空', () => {
    const p = remotePayload(remote({
      kind: 'webdav', url: ' https://dav.example.com/backups ', user: ' alice ',
      secret: 'pa55', bucket: 'stale', prefix: 'stale', region: 'stale',
    }))
    expect(p).toEqual({
      remote_kind: 'webdav',
      remote_url: 'https://dav.example.com/backups',
      remote_user: 'alice',
      remote_bucket: '',
      remote_prefix: '',
      remote_region: '',
      remote_secret: 'pa55',
    })
  })

  it('s3：bucket / prefix / region 才参与提交，同样去首尾空白', () => {
    const p = remotePayload(remote({
      kind: 's3', url: ' https://s3.example.com ', user: ' key ',
      bucket: ' bak ', prefix: ' nightly ', region: ' us-east-1 ',
    }))
    expect(p.remote_bucket).toBe('bak')
    expect(p.remote_prefix).toBe('nightly')
    expect(p.remote_region).toBe('us-east-1')
    expect(p.remote_user).toBe('key')
  })

  it('凭据留空 = 不改动：整个字段省略，绝不能发空串把已存密码抹掉', () => {
    const p = remotePayload(remote({ kind: 'webdav', url: 'https://dav.example.com', secret: '' }))
    expect('remote_secret' in p).toBe(false)
    expect(p.remote_url).toBe('https://dav.example.com')
  })

  it('凭据非空才带上', () => {
    const p = remotePayload(remote({ kind: 'webdav', url: 'https://dav.example.com', secret: 's3cr3t' }))
    expect(p.remote_secret).toBe('s3cr3t')
  })
})

describe('resultClass：last_result → 徽章配色', () => {
  it('ok = 绿，partial = 黄（本地成功 / 远端失败），其余含 null = 红', () => {
    expect(resultClass('ok')).toBe('badge-ok')
    expect(resultClass('partial')).toBe('badge-warn')
    expect(resultClass('failed')).toBe('badge-danger')
    expect(resultClass(null)).toBe('badge-danger')
  })
})
