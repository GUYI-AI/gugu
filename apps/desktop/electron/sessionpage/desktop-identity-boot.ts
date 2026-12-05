import { createLogger } from '../lib/logger'
import type { DeviceRuntimeHost } from '@gugu/core'
import { onElectronCloudAnswer } from '../supabase'
import type { createAccountAuth } from '../foundation/account'
import type { installSessionIdentityEvents } from './session-identity-events'
import { createCloudSessionNameAdopter } from './cloud-session-names'
import { createSessionpageIdentityHost } from './sessionpage-identity-host'

type EmdashBridge = typeof import('./emdash-main-bridge')
type IdentityHost = ReturnType<typeof createSessionpageIdentityHost>
type RenameNotice = ReturnType<typeof installSessionIdentityEvents>['tellRenamedAgentsSession']

interface DesktopSessionIdentityDeps {
  emdash: EmdashBridge
  getSessionpageAuth: ReturnType<typeof createAccountAuth>['sessionpageAuth']
  localDeviceId: () => Promise<string | null>
  getDeviceRuntimeHost: () => Pick<DeviceRuntimeHost, 'beginAgentRemoval'> | null
  tellRenamedAgentsSession: RenameNotice
  notifyAgentRenamed: (renamed: { agentUserId: string; displayName: string }) => void
}

export function installDesktopSessionIdentity(deps: DesktopSessionIdentityDeps): IdentityHost {
  const { emdash, getSessionpageAuth, localDeviceId, getDeviceRuntimeHost, tellRenamedAgentsSession, notifyAgentRenamed } = deps
  // @@@task-shell-port (#5012) 「给会话开账号」的口与网页版无头宿主共用(sessionpage-identity-host.ts);
  // 这里只喂它桌面版的四样:登录态、设备 id、项目名、会话事实。
  const sessionpageIdentityHost = createSessionpageIdentityHost({
    beforeIdentityRemoval: async id => {
      const settleRuntime = await getDeviceRuntimeHost()?.beginAgentRemoval(id)
      return removed => { settleRuntime?.(removed) }
    },
    getAuth: getSessionpageAuth,
    // #4320② 锁内解析:localDeviceId 不起 tick,不会派发要同一把锁的设备命令。
    resolveDeviceId: localDeviceId,
    birthGroupOf: (sessionId: string) => emdash.emdashBirthGroup(sessionId),
    birthExpertOf: (sessionId: string) => emdash.emdashBirthExpert(sessionId),
    privateFolderOf: (sessionId: string) => emdash.emdashPrivateFolder(sessionId),
    sessionFacts: (target, options) => emdash.emdashSessionProvisionInput(target, options),
    listSessionFacts: () => emdash.emdashSessionpageSessionFacts(),
  })
  emdash.setSessionIdentityHost(sessionpageIdentityHost)
  emdash.setSessionNamer({
    defaultName: (provider, taken) => sessionpageIdentityHost.defaultSessionName(provider, taken),
    // A task rename renames its agent: the shell's contacts re-read the published name.
    renameBound: async (sessionId, agentUserId, name, source) => {
      await sessionpageIdentityHost.renameBound(sessionId, agentUserId, name)
      // A person renamed the task: its agent learns its new name (an automatic first name is not news to it).
      if (source === 'manual') tellRenamedAgentsSession({ sessionId, agentUserId, displayName: name })
      notifyAgentRenamed({ agentUserId, displayName: name })
    },
  })

  return sessionpageIdentityHost
}

export function startSessionIdentityPublication(emdash: EmdashBridge, sessionpageIdentityHost: IdentityHost, getSessionpageAuth: DesktopSessionIdentityDeps['getSessionpageAuth']) {
  // A name renamed offline is published once the backend answers this process again (no timer).
  let publishing: Promise<void> | null = null
  const publishPendingSessionNames = () => {
    publishing ??= sessionpageIdentityHost.publishPendingNames()
      .catch((error: unknown) => createLogger('sessionpage/task-names').error({ error: String(error) }, 'Publishing pending task names failed'))
      .finally(() => { publishing = null })
  }
  onElectronCloudAnswer(() => { if (emdash.hasPendingSessionNames()) publishPendingSessionNames() })
  publishPendingSessionNames()
  // Cloud names first (a rename on another device is a person's), then the one-time legacy names (0043).
  // Both need the projected roster, so they become available once the session host booted (below).
  const adoptSessionNames = createCloudSessionNameAdopter({
    adopt: () => sessionpageIdentityHost.adoptCloudNames().then(() => emdash.adoptLegacySessionNames()).then(() => undefined),
    failed: (error) => createLogger('sessionpage/task-names').error({ error: String(error) }, 'Adopting cloud task names failed'),
  })
  // Tasks created before birth chats were recorded get their project's group (project-birth-backfill), on each sign-in.
  const backfillBirthChats = createCloudSessionNameAdopter({
    adopt: async () => { const auth = await getSessionpageAuth(); if (auth) await emdash.backfillProjectBirthChats(auth) },
    failed: (error) => createLogger('sessionpage/birth-chats').error({ error: String(error) }, 'Project birth chat backfill failed'),
  })
  const adoptSessionNamesAndBirths = () => adoptSessionNames().then(backfillBirthChats)
  const nativeInbox = emdash.startNativeConversationInboxHost({
    open: async target => (await sessionpageIdentityHost.ensureAgentAddress(target)).chatId, publication: sessionpageIdentityHost.nativePublication,
    failed: error => createLogger('sessionpage/personal-inbox').warn({ error: String(error) }, 'Personal conversation address remains pending'),
  })

  return { adoptSessionNames: adoptSessionNamesAndBirths, nativeInbox }
}
