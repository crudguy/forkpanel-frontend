/**
 * 站点弹窗的错误呈现：字段红字 + 顶部通用条 + 抖动序号 + 「滚到出错字段」。
 *
 * 从 SiteFormDialog 抽出来的是一条**完整的错误落点链**：谁来记、谁来清、谁来滚。
 * 这些状态被保存链路（useSiteSave）、日志清空（useSiteLogs）与证书区共用——
 * 收成一处后「谁清谁、序号何时递增」只有一份，也能脱离 `.vue` 单测。
 *
 * 仍由视图持有并注入下游：`formError` / `errSeq` 同时被几个 composable 写入，
 * 把 ref 的所有权再往下一层搬只会制造需要同步的第二份真相。
 */
import { nextTick, ref, type Ref } from 'vue'

export function useSiteFormErrors(box: Ref<HTMLElement | null>) {
  /** 弹窗内的**非字段**错误（网络失败 / 服务端异常等，归属不到某个输入框）。 */
  const formError = ref('')
  /** 弹窗内的**字段级**错误：键 = 表单字段名，值 = 给用户看的中文说明。 */
  const fieldErrs = ref<Record<string, string>>({})
  /**
   * 错误序号：每次保存失败自增，用作错误条的 `:key`。
   * 元素因此被重建，「抖动」动画才能**重复播放**——否则同一文案下 v-if 恒为 true、
   * 元素不重建，动画只播一次，用户连点「保存」得不到任何新反馈。
   */
  const errSeq = ref(0)

  /** 子组件（配置区）请求递增错误序号（错误条重建 → 抖动动画重播）。 */
  function bumpErr() { errSeq.value++ }

  /** 用户一改动该字段就撤掉它的红字提示：问题正在被修，不该继续吓人。 */
  function clearFieldErr(key: string) {
    if (fieldErrs.value[key]) delete fieldErrs.value[key]
  }

  /**
   * 把出问题的字段滚进视野。用 `nearest`——**已在视野内则纹丝不动**，
   * 只有真的看不见时才最小幅度滚动，避免"错误一出现页面就跳"。
   */
  function revealField(key: string) {
    nextTick(() => {
      box.value?.querySelector<HTMLElement>(`[data-f="${key}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    })
  }

  /** 打开 / 关闭弹窗时清空：下次打开一定是干净的，不会"什么都还没提交就顶着上次的红条"。 */
  function resetErrors() {
    formError.value = ''
    fieldErrs.value = {}
  }

  return { formError, fieldErrs, errSeq, bumpErr, clearFieldErr, revealField, resetErrors }
}
