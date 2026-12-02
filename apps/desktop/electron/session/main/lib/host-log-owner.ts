import { setLogFileOwner } from '@main/lib/file-logger'

/**
 * #4277 日志按账号分文件:宿主在 owner 边界处调用,会话页那份 gugu-task.log 跟着切。返回切换后的路径
 * (失败时是原路径,宿主据此打 warn)。❌ 写成 `export { x as y } from`:打包后成了未定义绑定(CI 守卫判红)。
 */
export function setSessionpageLogFileOwner(ownerUserId: string | null): string | undefined {
  return setLogFileOwner(ownerUserId)
}
