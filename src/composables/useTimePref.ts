/**
 * 显示时区的账号级持久化（042）。
 *
 * 为什么单开一个模块：`api/types.ts` 是纯格式化/状态模块（被单测在 node 环境
 * 导入，且不该依赖网络），而「什么时候读、什么时候写服务端」是流程决策，属于
 * 视图/登录流程的职责。把它塞进 types.ts 会让「一个格式化函数模块」顺带发起
 * HTTP 请求。
 *
 * 优先级：**服务端 > 本机**。同一浏览器换个人登录时不能继承上一个人的偏好——
 * 这正是 localStorage 方案的根本缺陷，也是这张表存在的理由。
 *
 * 迁移：服务端 `time_mode` 为 null 表示「该用户从未表态」，此时若本机已有显式
 * 选择（'utc'），回填一次，老用户升级后偏好不会被打回默认。'local' 是默认值，
 * 回填它只会在库里留一条无信息的记录，因此跳过。
 */
import { api } from '@/api/client'
import { API } from '@/api/endpoints'
import { setTimeMode, storedTimeMode, type TimeMode } from '@/api/types'

interface PrefsResp {
  /** null = 该用户从未设置过（不是「默认 local」） */
  time_mode: TimeMode | null
}

/** 登录 / 会话恢复后调用。失败由调用方 Catch（不能因此让登录失败）。 */
export async function syncTimePrefFromServer(): Promise<void> {
  const r = await api.get<PrefsResp>(API.preferences.self())
  if (r?.time_mode) {
    // 服务端有值就以它为准，并写回本机（localStorage + <html data-time>），
    // 下次未登录打开也不至于回到默认。
    setTimeMode(r.time_mode)
    return
  }
  // 服务端没表态：只有本机显式选过 UTC 才值得回填（见文件头「迁移」）
  if (storedTimeMode() === 'utc') await pushTimePref('utc')
}

/** 写服务端。失败向上抛——由调用方决定怎么提示，不在这里静默吞掉。 */
export async function pushTimePref(m: TimeMode): Promise<void> {
  await api.patch<PrefsResp>(API.preferences.self(), { time_mode: m })
}
