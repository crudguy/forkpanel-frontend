/**
 * 备份页的数据形状与纯函数（从 BackupsView 抽出）。
 *
 * 这些是「新建 / 编辑 / 远端副本」共用的口径：凭据省略语义、结果徽章配色、
 * 新建表单默认值。放在视图里只能靠 review 保证一致，抽出来后可单测钉死。
 */
import { emptyRemote, type RemoteConfig } from '@/api/types'

export interface Plan {
  id: number; kind: string; target: string; cron_expr: string | null
  keep_count: number; dest_dir: string; enabled: boolean
  last_run_at: number | null; last_result: string | null
  /** 产物是否静态加密（AES-256-GCM；主密钥不落库，丢了就解不开） */
  encrypt: boolean
  /** 远端副本类型；null = 仅本地 */
  remote_kind: string | null
  remote_url: string | null
  remote_bucket: string | null
  remote_prefix: string | null
  remote_region: string | null
  remote_user: string | null
  /** 是否已存凭据。**只有这个布尔**——凭据值永远不会下发 */
  remote_has_secret: boolean
}

export interface Artifact { name: string; size: number; mtime: number }

export interface PlanForm {
  kind: string
  target: string
  dest_dir: string
  cron_expr: string
  keep_count: number
  encrypt: boolean
  remote: RemoteConfig
}

/** 新建计划的空表单。每次返回全新对象 / 远端配置，避免上一轮输入串到下一次。 */
export function newPlanForm(): PlanForm {
  return {
    kind: 'panel', target: 'panel', dest_dir: 'plans',
    // 默认开启（G12）：产物一旦离机（U 盘 / 对象存储 / 换机器），未加密等于交出
    // 整站配置与审计明细。代价是「主密钥丢失 = 备份全废」，由风险横幅 + 文档 §4.1
    // 的异地离线副本兜住。真要明文必须自己取消勾选。
    cron_expr: '', keep_count: 7, encrypt: true,
    remote: emptyRemote(),
  }
}

/** 编辑态：计划本体 + 表单字段 + 远端副本（凭据永不回显，留空 = 沿用已存凭据）。 */
export interface EditPlanState {
  plan: Plan
  cron: string
  keep: number
  encrypt: boolean
  enabled: boolean
  dest: string
  remote: RemoteConfig
}

/**
 * 表单 → 请求体。
 *
 * 凭据为空时**整个字段省略**，与后端"缺省/空串 = 保留已存凭据"的三态语义对齐；
 * 不能发空串去表达"清空"，那会让用户每次改 URL 都顺手把凭据抹掉。
 * s3 → webdav 切换时显式把 bucket/prefix/region 置空，避免残留上一套配置。
 */
export function remotePayload(c: RemoteConfig): Record<string, string> {
  if (!c.kind) return { remote_kind: 'none' }
  const p: Record<string, string> = {
    remote_kind: c.kind,
    remote_url: c.url.trim(),
    remote_user: c.user.trim(),
    remote_bucket: c.kind === 's3' ? c.bucket.trim() : '',
    remote_prefix: c.kind === 's3' ? c.prefix.trim() : '',
    remote_region: c.kind === 's3' ? c.region.trim() : '',
  }
  if (c.secret) p.remote_secret = c.secret
  return p
}

/** last_result → 徽章配色。文案已统一到 types.ts 的 backupResultLabel。 */
export function resultClass(r: string | null): string {
  if (r === 'ok') return 'badge-ok'
  return r === 'partial' ? 'badge-warn' : 'badge-danger'
}
