/**
 * 弹窗内的「左侧分区导航」（站点 / 应用两个编辑弹窗共用）。
 *
 * 两边此前各写一份同款逻辑：点 rail 滚到分区、滚动时反向高亮、字段错误在 rail 上
 * 亮红点。复制一旦漂移，用户就会遇到「红点在这一段、错误在另一段」这类只靠肉眼
 * 才能发现的问题。这里只收纯导航逻辑，字段校验与错误文案仍归各自视图。
 *
 * `lockHighlight`：末尾分区下方内容不足时 scrollTo 会被浏览器夹到最大滚动位置，
 * onBodyScroll 据此又把高亮弹回上一个分区——点导航/错误定位后短暂锁住高亮。
 */
import { computed, ref, type Ref } from 'vue'

export interface SectionDef {
  readonly id: string
  readonly label: string
}

export function useSectionNav(opts: {
  /** 滚动容器（弹窗正文） */
  body: Ref<HTMLElement | null>
  sections: readonly SectionDef[]
  /** 字段 → 错误文案；只用来算 rail 红点，不改写它 */
  fieldErrs: Ref<Record<string, string>>
  /** 字段 → 所属分区 id（返回空串表示不归属任何分区） */
  fieldSection: (key: string) => string
  /** 滚动落点相对分区顶部的偏移（默认 14，与旧实现一致） */
  offset?: number
}) {
  const firstId = opts.sections[0]?.id ?? ''
  const activeSec = ref<string>(firstId)
  let lockUntil = 0

  /** 分区是否有字段级错误：rail 上对应项亮红点，用户切到别的分区后仍知道哪儿没改对。 */
  const secErrs = computed<Record<string, boolean>>(() => {
    const m: Record<string, boolean> = {}
    for (const k of Object.keys(opts.fieldErrs.value)) {
      const sec = opts.fieldSection(k)
      if (sec) m[sec] = true
    }
    return m
  })

  function lockHighlight(ms = 600) { lockUntil = Date.now() + ms }

  function scrollToSec(id: string) {
    const body = opts.body.value
    if (!body) return
    const el = body.querySelector<HTMLElement>('#' + id)
    if (!el) return
    body.scrollTo({ top: Math.max(0, el.offsetTop - (opts.offset ?? 14)), behavior: 'smooth' })
    activeSec.value = id
    lockHighlight()
  }

  function onBodyScroll() {
    if (Date.now() < lockUntil) return
    const body = opts.body.value
    if (!body) return
    const top = body.scrollTop + 28
    let cur: string = firstId
    for (const s of opts.sections) {
      const el = body.querySelector<HTMLElement>('#' + s.id)
      if (el && el.offsetTop <= top) cur = s.id
    }
    activeSec.value = cur
  }

  /** 每次打开弹窗都从第一段顶部开始：上次停在哪段不该带进新的一次编辑。 */
  function resetTop() {
    opts.body.value?.scrollTo({ top: 0 })
    activeSec.value = firstId
  }

  return { activeSec, secErrs, scrollToSec, onBodyScroll, lockHighlight, resetTop }
}
