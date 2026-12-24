/**
 * 站点弹窗里的目录选择器状态（站点根目录 + 路由级根目录）。
 *
 * 同一时刻只能开一个 DirectoryPickerDialog：站点级与路由级互斥（不会同时开）。
 */
import { ref, type Ref } from 'vue'
import type { SiteForm } from './siteFormModel'

export function useSiteDirPickers(form: Ref<SiteForm>) {
  const pickerOpen = ref(false)
  const routePickerIdx = ref(-1)
  const routePickerOpen = ref(false)

  function openRootPicker() { pickerOpen.value = true }
  function onPickRoot(p: string) {
    form.value.root = p
    pickerOpen.value = false
  }
  function openRouteRootPicker(i: number) {
    routePickerIdx.value = i
    routePickerOpen.value = true
  }
  function onPickRouteRoot(p: string) {
    if (routePickerIdx.value >= 0) form.value.routes[routePickerIdx.value].root = p
    routePickerOpen.value = false
    routePickerIdx.value = -1
  }

  return {
    pickerOpen, routePickerIdx, routePickerOpen,
    openRootPicker, onPickRoot, openRouteRootPicker, onPickRouteRoot,
  }
}
