/**
 * 通用输入弹窗 + 建目录/重命名/改权限单测 + 视图接线守卫。
 *
 * 重点钉住审计 F3/U5 的教训：校验错误必须留在弹窗自己的 askErr（写页面级 error
 * 会被遮罩挡住 ⇒ 用户只看到「点确定没反应」），以及 ask ref 必须与 useFileBatch
 * 共用同一份（批量移动/复制也靠它填目标目录）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { nextTick, ref } from 'vue'
import type { FileEntry } from '@/composables/useFileTabs'

const { closeMock, useModalMock } = vi.hoisted(() => ({
  closeMock: vi.fn(),
  useModalMock: vi.fn(
    (_isOpen: () => boolean, _box: unknown, _onClose: () => void) => ({ close: closeMock }),
  ),
}))
vi.mock('@/api/client', () => ({
  api: { post: vi.fn() },
  errorText: vi.fn((e: unknown) => (e as Error).message),
}))
vi.mock('@/composables/useToast', () => ({ toast: vi.fn() }))
vi.mock('@/composables/useModal', () => ({ useModal: useModalMock }))

const { api } = await import('@/api/client')
const { toast } = await import('@/composables/useToast')
const { API } = await import('@/api/endpoints')
const { useFileAsk } = await import('./useFileAsk')

const entry = (p: Partial<FileEntry> = {}): FileEntry => ({
  name: 'a.txt', kind: 'file', size: 1, mode: '644', owner: 'u',
  modified: 1, sensitive: false, ...p,
})

function make() {
  const error = ref('')
  const reload = vi.fn()
  const m = useFileAsk({ error, reload, full: (name) => `/home/u/${name}` })
  return { m, error, reload }
}

beforeEach(() => { vi.clearAllMocks() })

describe('useFileAsk · 提交与校验', () => {
  it('校验失败：错误留弹窗本层，不关弹窗，onOk 不执行', () => {
    const { m } = make()
    const onOk = vi.fn()
    m.ask.value = { title: 'x', label: 'v', value: '  ', validate: v => v.trim() ? null : '不能为空', onOk }
    m.askOk()
    expect(m.askErr.value).toBe('不能为空')
    expect(m.ask.value).not.toBeNull()
    expect(onOk).not.toHaveBeenCalled()
  })

  it('校验通过：trim 后的值传给 onOk，弹窗关闭', () => {
    const { m } = make()
    const onOk = vi.fn()
    m.ask.value = { title: 'x', label: 'v', value: '  new  ', onOk }
    m.askOk()
    expect(onOk).toHaveBeenCalledWith('new')
    expect(m.ask.value).toBeNull()
    expect(m.askErr.value).toBe('')
  })

  it('换一次弹窗内容就清掉上次校验错误', async () => {
    const { m } = make()
    m.ask.value = { title: 'x', label: 'v', value: '', validate: () => '旧错误', onOk: vi.fn() }
    m.askOk()
    expect(m.askErr.value).toBe('旧错误')
    m.ask.value = { title: 'y', label: 'v', value: '', onOk: vi.fn() }
    await nextTick()
    expect(m.askErr.value).toBe('')
  })

  it('统一弹窗出口来自 useModal：X / 遮罩 / 取消都走 closeAsk', () => {
    const { m } = make()
    m.ask.value = { title: 'x', label: 'v', value: '', onOk: vi.fn() }
    expect(useModalMock).toHaveBeenCalledTimes(1)
    expect(useModalMock.mock.calls[0][2]).toBeInstanceOf(Function)
    m.closeAsk()
    expect(closeMock).toHaveBeenCalled()
  })
})

describe('useFileAsk · 三个文件动作', () => {
  it('建目录：POST mkdir + toast + 重拉', async () => {
    vi.mocked(api.post).mockResolvedValue({})
    const { m, reload } = make()
    m.askMkdir()
    expect(m.ask.value).toMatchObject({ title: '新建文件夹', value: '', placeholder: 'new-folder' })
    m.ask.value!.value = ' sub '
    m.askOk()
    await vi.waitFor(() => expect(api.post).toHaveBeenCalledWith(API.files.mkdir(), {
      path: '/home/u/sub',
    }))
    expect(toast).toHaveBeenCalledWith('已创建 sub')
    expect(reload).toHaveBeenCalled()
  })

  it('重命名：空名先拦；合法名 PATCH 式 POST rename（from/to 都是规范路径）', async () => {
    vi.mocked(api.post).mockResolvedValue({})
    const { m } = make()
    m.askRename(entry({ name: 'old.txt' }))
    expect(m.ask.value!.validate!('   ')).toBe('名称不能为空')
    m.ask.value!.value = 'new.txt'
    m.askOk()
    await vi.waitFor(() => expect(api.post).toHaveBeenCalledWith(API.files.rename(), {
      from: '/home/u/old.txt', to: '/home/u/new.txt',
    }))
  })

  it('改权限：非八进制拦在弹窗内，合法 644 才发请求', async () => {
    vi.mocked(api.post).mockResolvedValue({})
    const { m } = make()
    m.askChmod(entry({ name: 'a.txt', mode: '644' }))
    expect(m.ask.value!.validate!('999')).toContain('八进制')
    expect(m.ask.value!.validate!('644')).toBeNull()
    m.askOk()
    await vi.waitFor(() => expect(api.post).toHaveBeenCalledWith(API.files.chmod(), {
      path: '/home/u/a.txt', mode: '644',
    }))
  })

  it('动作失败写页面级 error（一次请求换来可见原因，不是静默）', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('父目录只读'))
    const { m, error, reload } = make()
    m.askMkdir()
    m.ask.value!.value = 'sub'
    m.askOk()
    await vi.waitFor(() => expect(error.value).toBe('父目录只读'))
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('FilesView · 输入弹窗接线守卫', () => {
  const SRC = readFileSync(new URL('../views/FilesView.vue', import.meta.url), 'utf8')
  const SCRIPT = SRC.slice(0, SRC.indexOf('\n<template>'))
    .replace(/^[ \t]*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  const TEMPLATE = SRC.slice(SRC.indexOf('<template>'), SRC.lastIndexOf('</template>'))
  const count = (s: string, needle: string) => s.split(needle).length - 1

  it('弹窗只从 useFileAsk 接线一次，视图不再另写一份', () => {
    expect(count(SCRIPT, 'useFileAsk(')).toBe(1)
    for (const needle of [
      'function askOk(', 'const ask = ref(', 'const askErr = ref(', 'const askBox = ref(',
      'function askMkdir(', 'function askRename(', 'function askChmod(', 'window.prompt',
      'API.files.mkdir()', 'API.files.rename()', 'API.files.chmod()',
    ]) expect(SCRIPT, needle).not.toContain(needle)
  })

  it('ask ref 仍接进 useFileBatch（批量移动/复制共用同一个弹窗）', () => {
    const batchAt = SCRIPT.indexOf('useFileBatch({')
    expect(batchAt).toBeGreaterThan(-1)
    const batchBlock = SCRIPT.slice(batchAt, batchAt + 500)
    expect(batchBlock).toContain('ask,')
    expect(SCRIPT).toContain('full,\n})')  // useFileAsk 的 full 仍是视图的规范路径函数
  })

  it('模板仍绑定同一批弹窗名字', () => {
    for (const needle of [
      'v-if="ask"', '@click.self="closeAsk"', 'v-model="ask.value"',
      '@keyup.enter="askOk"', 'v-if="askErr"', '@click="askMkdir"',
      'askRename(e)', 'askChmod(e)', '{{ ask.okText ?? \'确定\' }}',
    ]) expect(TEMPLATE, needle).toContain(needle)
  })
})
