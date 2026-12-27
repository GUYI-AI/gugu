import { app, safeStorage } from 'electron'
import type { RuntimeAuthProvider } from '@gugu/core'
import { createChatChannelsClient } from '@gugu/core/cloud/chatChannels'
import { cloudComputerBaseUrl } from '@gugu/core/cloud/cloudComputer'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { createLogger } from '../lib/logger'
import { handOffLegacyWechat } from './handoff'
import { LegacyWechatStore } from './store'
import { dataPath } from '@gugu/core/local/state/localData'

export function createWechatHandoffHost({ serverMode, readAuth }: {
  serverMode: boolean
  readAuth: RuntimeAuthProvider['getAuth']
}) {
  // 「设置 → 聊天渠道 → 微信」的收发在云电脑管家上(#7199,桌面关了照样能聊);界面直接调管家。
  // 主进程只剩一件事:桌面第一版在本机连过的微信,登录后交给管家、交完删掉本机那份(owner 不用重扫)。
  let wechatHandOff: Promise<unknown> | null = null
  function handOffWechatIfAny(): void {
    if (serverMode || wechatHandOff) return
    wechatHandOff = (async () => {
      const auth = await readAuth()
      if (!auth?.accessToken || !auth.userId) return
      const baseUrl = cloudComputerBaseUrl({ enabled: await capabilityOffered('cloud_computer'), override: process.env.GUGU_CLOUD_COMPUTER_URL ?? null, supabaseUrl: getSupabaseUrl() })
      await handOffLegacyWechat({
        userId: auth.userId,
        store: new LegacyWechatStore(dataPath(app.getPath('userData'), 'wechat-channel'), { decrypt: (data) => safeStorage.decryptString(data) }),
        client: baseUrl
          ? createChatChannelsClient({ baseUrl, accessToken: async () => auth.accessToken, anonKey: getSupabaseAnonKey() })
          : null,
        log: createLogger('wechat-channel'),
      })
    })()
      .catch((error: unknown) => createLogger('wechat-channel').warn({ error: error instanceof Error ? error.message : String(error) }, 'wechat hand-off crashed'))
      .finally(() => {
        wechatHandOff = null
      })
  }

  return handOffWechatIfAny
}
