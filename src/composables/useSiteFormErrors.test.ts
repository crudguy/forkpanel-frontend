// @vitest-environment jsdom
/**
 * 弹窗错误呈现的落点约定：清字段红字、整批复位、递增抖动序号、滚到出错字段。
 * 这些动作此前散在 SiteFormDialog 里，只有「手点一遍」能验；抽出来后在此钉住。
 */
import { describe, it, expect, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { useSiteFormErrors } from './useSiteFormErrors'

describe('useSiteFormErrors', () => {
  it('clearFieldErr 只删指定字段的红字，不动其它字段与通用条', () => {
    const { formError, fieldErrs, clearFieldErr } = useSiteFormErrors(ref(null))
    formError.value = '服务端挂了'
    fieldErrs.value = { name: '必填', domains: '格式不对' }
    clearFieldErr('name')
    expect(fieldErrs.value).toEqual({ domains: '格式不对' })
    expect(formError.value).toBe('服务端挂了')
  })

  it('clearFieldErr 对没有错误的字段是空操作（不凭空造键）', () => {
    const { fieldErrs, clearFieldErr } = useSiteFormErrors(ref(null))
    clearFieldErr('root')
    expect(fieldErrs.value).toEqual({})
  })

  it('resetErrors 同时清掉通用条与全部字段红字', () => {
    const { formError, fieldErrs, resetErrors } = useSiteFormErrors(ref(null))
    formError.value = '网络失败'
    fieldErrs.value = { name: '必填' }
    resetErrors()
    expect(formError.value).toBe('')
    expect(fieldErrs.value).toEqual({})
  })

  it('bumpErr 递增序号（错误条 :key 变化 → 抖动动画重播）', () => {
    const { errSeq, bumpErr } = useSiteFormErrors(ref(null))
    expect(errSeq.value).toBe(0)
    bumpErr()
    expect(errSeq.value).toBe(1)
  })

  it('revealField 滚动到带 data-f 的控件；控件不在时静默跳过', async () => {
    const box = document.createElement('div')
    const target = document.createElement('input')
    target.setAttribute('data-f', 'name')
    const scroll = vi.fn()
    target.scrollIntoView = scroll
    box.appendChild(target)
    const { revealField } = useSiteFormErrors(ref(box))

    revealField('name')
    await nextTick()
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })

    // 没有对应控件（错误归属不到可见输入框）不该抛错
    revealField('not-exist')
    await nextTick()
    expect(scroll).toHaveBeenCalledTimes(1)
  })
})
