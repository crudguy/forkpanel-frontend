import { api } from '@/api/client'

/**
 * 软件官方 logo 数据（simple-icons 的 SVG path，16 个包）。
 *
 * 27.6 KB raw（独立 gzip ≈ 12 KB）是纯静态数据，原先编在 PkgIcon.vue 里随
 * ServicesView chunk 下发；现外置为 `public/pkg-logos.json`（发布到站点根），
 * 按需拉取并模块级缓存。拉取前 / 失败时组件走原有的首字母彩色徽章兜底。
 */
export interface PkgLogo {
  brand: string
  color: string
  d: string
}
export type PkgLogoTable = Record<string, PkgLogo>

/** 外置数据路径：`public/pkg-logos.json` → 站点根 `/pkg-logos.json`。 */
export const PKG_LOGOS_PATH = '/pkg-logos.json'

let cache: PkgLogoTable | null = null
let pending: Promise<PkgLogoTable> | null = null

/** 读取 logo 表：经统一 client 的 staticJson 拉取（同 public/help/cli.json 口径，
 *  不直接 fetch——直接 fetch 会绕过 CSRF/401 契约守卫），成功后模块级缓存；
 *  并发调用共享同一个请求。失败不缓存，下次可重试。 */
export function loadPkgLogos(): Promise<PkgLogoTable> {
  if (cache) return Promise.resolve(cache)
  if (!pending) {
    pending = api.staticJson<PkgLogoTable>(PKG_LOGOS_PATH)
      .then((t) => { cache = t; return t })
      .finally(() => { pending = null })
  }
  return pending
}
