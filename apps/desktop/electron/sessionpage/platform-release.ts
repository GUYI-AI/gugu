import { rm } from 'node:fs/promises'

interface HeldRelease {
  accessSessionId: string; surface: string; keepAliveTimer?: ReturnType<typeof setTimeout> | null
  settingsPath?: string | null; credentialConfigPath?: string | null; helperPath?: string | null
}
interface ReleasePorts {
  detachLive(): void
  detachRoute(): void
  revoke(): Promise<void>
  log: { info(fields: object, message: string): void; error(fields: object, message: string): void }
}
/** Never rejects for a failed revoke or file removal: whether a session stopped is
 * decided by its process, not by this cleanup. A failed revoke leaves the ledger
 * row in place and the next start settles it. */
export async function performPlatformRelease(sessionId: string,
  held: HeldRelease, ports: ReleasePorts, guarded: boolean): Promise<void> {
  ports.log.info({ sessionId, accessSessionId: held.accessSessionId, surface: held.surface, guarded }, '平台令牌结清:撤销这条会话手里那一份')
  if (held.keepAliveTimer) clearTimeout(held.keepAliveTimer)
  ports.detachLive()
  if (held.settingsPath) await rm(held.settingsPath, { force: true }).catch((error: unknown) => {
    ports.log.error({ sessionId, file: held.settingsPath, err: error }, '删除会话 platform settings 文件失败')
  })
  for (const file of [held.credentialConfigPath, held.helperPath]) {
    if (!file) continue
    await rm(file, { force: true }).catch((error: unknown) => {
      ports.log.error({ sessionId, file, err: error }, '删除会话 platform credential 文件失败')
    })
  }
  ports.detachRoute()
  await ports.revoke().catch((error: unknown) => {
    ports.log.error({ sessionId, accessSessionId: held.accessSessionId, err: error }, '平台令牌撤销失败:账本保留这张票,下次启动结清')
  })
}
