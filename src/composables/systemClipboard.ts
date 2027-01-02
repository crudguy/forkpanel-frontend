/**
 * 写入系统剪贴板的唯一入口（全站「复制」按钮共用）。
 *
 * 面板常以 http://IP 访问（非安全上下文），`navigator.clipboard` 在该场景
 * 不存在或抛 NotAllowedError；此时退到隐藏 textarea + execCommand 兜底
 * （API 已废弃但可用面最广）。两条路都失败才返回 false——调用方必须
 * 明确提示「请手动复制」，不许假装成功。
 *
 * 兜底分支的 textarea 样式走 CSSOM（el.style.*），不产生 style 属性注入，
 * 不受 CSP `style-src-attr` 约束。
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 安全上下文缺失或权限被拒：继续走下面的兜底，不向用户抛原始错误
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    // execCommand 也被禁用：返回 false，由调用方提示用户手动复制
  }
  ta.remove()
  return ok
}
