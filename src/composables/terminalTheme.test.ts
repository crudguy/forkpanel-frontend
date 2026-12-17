// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { styleNonce, xtermDocument } from './terminalTheme'

/**
 * 终端 CSP nonce 守卫。
 *
 * 回归背景：CSP `style-src-elem 'self' 'nonce-...'` 会拦截没有 nonce 的 xterm DOM
 * renderer 动态注入的 <style>，导致终端「没光标、没 ANSI 颜色」。后端逐响应下发
 * nonce 到 <html data-csp-nonce>，前端必须读它并给 xterm 创建的 style 元素挂上。
 * 下面四组断言钉住这条链路：读得到、挂得对、无 nonce 时零副作用、Proxy 调用不炸。
 */

function clearNonce() {
  document.documentElement.removeAttribute('data-csp-nonce')
}

describe('terminal style nonce', () => {
  afterEach(() => clearNonce())

  it('styleNonce 读取 html 上的一次性 nonce，缺失时返回空串', () => {
    clearNonce()
    expect(styleNonce()).toBe('')
    document.documentElement.setAttribute('data-csp-nonce', 'aabbccdd')
    expect(styleNonce()).toBe('aabbccdd')
  })

  it('xtermDocument 给 style 元素挂 nonce，其他元素不受影响', () => {
    document.documentElement.setAttribute('data-csp-nonce', 'deadbeef')
    const doc = xtermDocument()

    // 必须仍是真 Document（xterm Terminal.ts 用 instanceof Document 校验）
    expect(doc instanceof Document).toBe(true)

    const style = doc.createElement('style')
    expect(style.getAttribute('nonce')).toBe('deadbeef')

    // 非 style 元素不能被污染（xterm 会创建大量 div/textarea/span）
    for (const tag of ['div', 'textarea', 'span']) {
      expect(doc.createElement(tag).hasAttribute('nonce')).toBe(false)
    }
  })

  it('无 nonce 时返回原始 document（零副作用）', () => {
    clearNonce()
    expect(xtermDocument()).toBe(document)
  })

  it('Proxy 上调原生 DOM 方法不报 Illegal invocation（xterm.open 会用到）', () => {
    document.documentElement.setAttribute('data-csp-nonce', 'cafebabe')
    const doc = xtermDocument()
    // 这些方法经 Proxy 调用时 this 必须是真实 document，否则原生方法抛 Illegal invocation。
    expect(() => doc.querySelectorAll('head')).not.toThrow()
    expect(doc.querySelectorAll('head').length).toBe(1)
    const frag = doc.createDocumentFragment()
    expect(frag).toBeInstanceOf(DocumentFragment)
    expect(() => doc.getElementById('app')).not.toThrow()
  })
})
