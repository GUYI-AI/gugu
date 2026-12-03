import { platformCredentials } from './host-api/session-state'

// #921 平台保管的凭据(高德):开机、登录变了就问一次平台哪些连着,本机账号表照着改 —— 另一台设备连的,这台也算连着;
// #649 留在本机的 key 也在这一步传上去。要等会话页后端 boot 完(账号表是它建的),之前来的那一下由 boot 之后那次补上。
export function createPlatformCredentialRefresh() {
  let platformCredentialsBoot: Promise<unknown> | null = null

  function refresh(): void {
    if (!platformCredentialsBoot) return
    void platformCredentialsBoot.then(() => {
      platformCredentials.invalidate()
      return platformCredentials.refresh()
    })
  }

  function watchBoot(boot: Promise<void>): void {
    platformCredentialsBoot = boot.catch(() => undefined)
  }

  return { refresh, watchBoot }
}
