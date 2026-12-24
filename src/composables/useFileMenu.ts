/**
 * 文件页右键 / 「更多」菜单的状态与菜单项（从 FilesView 抽离）。
 *
 * 为什么抽出来：菜单项就是一套**权限 + 条目类型 + 剪贴板状态**的组合规则，
 * 放进 .vue 里既没法单测，也容易在复制/剪切/删除之间漏掉 canWrite 判断——
 * 那种漏判在界面上完全正常（只是按钮点了后端报错），只有读源码才发现。
 *
 * 两条硬语义：
 * 1. **敏感条目只给元数据操作**（复制路径 / 属性）：内容读取、下载、编辑、
 *    剪切、删除全部不出现。后端也会拒，但菜单先不给出可点的入口。
 * 2. **粘贴只在剪贴板非空且可写时出现**；对目录行额外给「粘贴到此处」，
 *    让用户不用先进入目录再粘贴。
 */
import { nextTick, ref, type Ref } from 'vue'
import type { FileEntry } from './useFileTabs'

export type FileMenuAction =
  | 'open' | 'download' | 'edit' | 'copy' | 'cut' | 'paste'
  | 'rename' | 'chmod' | 'delete' | 'copyPath' | 'props'
  | 'mkdir' | 'upload' | 'refresh'

export interface FileMenuItem {
  id: FileMenuAction | 'sep'
  label: string
  icon?: string
  danger?: boolean
  disabled?: boolean
  /** 分隔线：不是按钮，渲染成一条线 */
  sep?: boolean
}

export type MenuTarget =
  | { kind: 'row'; entry: FileEntry; entries: FileEntry[] }
  | { kind: 'blank' }

const SEP: FileMenuItem = { id: 'sep', label: '', sep: true }

/**
 * 菜单项构造（纯函数，便于单测）。
 *
 * @param target 右键 / 「更多」的目标：条目行或页面空白
 * @param canWrite 当前账号能否写（RBAC + 能力位）
 * @param clipCount 当前剪贴板条目数（0 = 没有可粘贴内容）
 */
export function buildFileMenu(
  target: MenuTarget, canWrite: boolean, clipCount: number,
): FileMenuItem[] {
  if (target.kind === 'blank') {
    const out: FileMenuItem[] = []
    if (canWrite) {
      out.push({
        id: 'paste',
        label: clipCount ? `粘贴（${clipCount} 项）` : '粘贴',
        icon: 'clipboard',
        disabled: clipCount === 0,
      })
      out.push({ id: 'mkdir', label: '新建文件夹', icon: 'plus' })
      out.push({ id: 'upload', label: '上传文件', icon: 'download' })
    }
    out.push({ id: 'refresh', label: '刷新', icon: 'refresh' })
    out.push(SEP)
    out.push({ id: 'copyPath', label: '复制当前路径', icon: 'copy' })
    return out
  }

  // 混选里只要有一个受保护项，整组就只给元数据操作——绝不能因为主目标是普通文件，
  // 就让菜单对整组（含受保护项）给出下载/删除。
  if (target.entries.some((e) => e.sensitive) || target.entry.sensitive) {
    return [
      { id: 'copyPath', label: '复制路径', icon: 'copy' },
      { id: 'props', label: '属性', icon: 'info' },
    ]
  }

  const single = target.entries.length === 1 ? target.entries[0] : null
  const out: FileMenuItem[] = []
  if (single) {
    if (single.kind === 'dir') {
      out.push({ id: 'open', label: '打开', icon: 'folder' })
      if (canWrite && clipCount > 0) {
        out.push({ id: 'paste', label: `粘贴到此处（${clipCount} 项）`, icon: 'clipboard' })
      }
    } else {
      out.push({ id: 'download', label: '下载', icon: 'download' })
      if (canWrite) out.push({ id: 'edit', label: '编辑', icon: 'note' })
    }
    out.push(SEP)
  }

  out.push({ id: 'copy', label: '复制', icon: 'copy' })
  if (canWrite) out.push({ id: 'cut', label: '剪切', icon: 'scissors' })

  if (single) {
    if (canWrite) {
      out.push(
        { id: 'rename', label: '重命名', icon: 'edit' },
        { id: 'chmod', label: '权限', icon: 'key' },
      )
    }
    out.push(SEP)
    out.push(
      { id: 'copyPath', label: '复制路径', icon: 'copy' },
      { id: 'props', label: '属性', icon: 'info' },
    )
    if (canWrite) {
      out.push(SEP)
      out.push({ id: 'delete', label: '删除', icon: 'trash', danger: true })
    }
  } else {
    out.push(SEP)
    out.push({ id: 'copyPath', label: `复制 ${target.entries.length} 个路径`, icon: 'copy' })
    if (canWrite) {
      out.push({
        id: 'delete', label: `删除 ${target.entries.length} 项`, icon: 'trash', danger: true,
      })
    }
  }
  return out
}

export function useFileMenu(opts: {
  canWrite: () => boolean
  /** 剪贴板条目数（0 = 没有可粘贴内容） */
  clipCount: () => number
  /** 菜单面板容器：用于打开后按真实尺寸把它夹回视口内 */
  menuBox: Ref<HTMLElement | null>
}) {
  const menuOpen = ref(false)
  const menuX = ref(0)
  const menuY = ref(0)
  const menuTarget = ref<MenuTarget>({ kind: 'blank' })
  const menuItems = ref<FileMenuItem[]>([])
  /** 打开菜单的触发元素：键盘关闭 / 选中动作后把焦点还回去 */
  let opener: HTMLElement | null = null

  /** 先按点击坐标摆放，等渲染后再量真实宽高夹回视口（右下角右键会溢出屏幕）。 */
  function place(px: number, py: number) {
    menuX.value = px
    menuY.value = py
    void nextTick(() => {
      const el = opts.menuBox.value
      const pad = 8
      const w = el?.offsetWidth ?? 220
      const h = el?.offsetHeight ?? 320
      menuX.value = Math.min(Math.max(pad, px), Math.max(pad, window.innerWidth - w - pad))
      menuY.value = Math.min(Math.max(pad, py), Math.max(pad, window.innerHeight - h - pad))
    })
  }

  /** 可聚焦的菜单项（跳过分隔线与 disabled 项）。 */
  function buttons(): HTMLButtonElement[] {
    return Array.from(opts.menuBox.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
      .filter((b) => !b.disabled)
  }

  function focusMenuItem(i: number) {
    const list = buttons()
    if (!list.length) return
    list[(i + list.length) % list.length].focus()
  }

  function openMenu(target: MenuTarget, px: number, py: number, openEl?: HTMLElement) {
    opener = openEl ?? null
    menuTarget.value = target
    menuItems.value = buildFileMenu(target, opts.canWrite(), opts.clipCount())
    menuOpen.value = true
    place(px, py)
    // 打开即把焦点搬进第一项：读屏进入「菜单」键盘模型，鼠标用户也能直接方向键
    void nextTick(() => focusMenuItem(0))
  }

  function closeMenu() {
    menuOpen.value = false
  }

  /** 键盘 / 选择动作的关闭路径：焦点还给触发按钮（右键没有触发元素，跳过）。 */
  function closeAndRestore() {
    closeMenu()
    if (opener?.isConnected) opener.focus()
    opener = null
  }

  /** 方向键 / Home / End / Esc / Tab 的菜单键盘模型。 */
  function onMenuKeydown(ev: KeyboardEvent) {
    if (ev.key === 'Escape') { ev.preventDefault(); closeAndRestore(); return }
    if (ev.key === 'Tab') { closeAndRestore(); return }
    const list = buttons()
    if (!list.length) return
    const i = list.indexOf(document.activeElement as HTMLButtonElement)
    if (ev.key === 'ArrowDown') { ev.preventDefault(); focusMenuItem(i + 1) }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); focusMenuItem(i < 0 ? -1 : i - 1) }
    else if (ev.key === 'Home') { ev.preventDefault(); focusMenuItem(0) }
    else if (ev.key === 'End') { ev.preventDefault(); focusMenuItem(list.length - 1) }
  }

  /** 「更多」按钮的 aria-expanded：只有当前行是菜单锚点时为真。 */
  function isRowFor(name: string): boolean {
    return menuOpen.value && menuTarget.value.kind === 'row'
      && menuTarget.value.entry.name === name
  }

  return {
    menuOpen, menuX, menuY, menuTarget, menuItems,
    openMenu, closeMenu, closeAndRestore, onMenuKeydown, isRowFor,
  }
}
