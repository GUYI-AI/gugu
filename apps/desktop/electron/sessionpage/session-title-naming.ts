import type { RuntimeAuthProvider } from '@gugu/core'
import { createLogger } from '../lib/logger'
import { createSessionTitleNamer } from '../session-title-namer'
import { awaitSessionpageCloudIdentity, onSessionpageAgentProvisioned } from './emdash-agent-provisioning'
import { appSettingsService, applyGeneratedTitle, sessionEvents, sessionTitleIsFallback } from './host-api/session-state'

// #7337 咕咕给新会话起名:建会话时记下,这条会话拿到 agent 身份(签票要挂在它名下)时以它的名义找设置里的模型要一个短名。
// 自动名先到先得:harness 先起了名 / 人先改了名,落库那一刻就不收(applyGeneratedTitle)。
export function installSessionTitleNaming(desktopAuthProvider: () => RuntimeAuthProvider | null): void {
  const sessionTitleNamer = createSessionTitleNamer({
    authProvider: () => desktopAuthProvider(),
    awaitAgentIdentity: awaitSessionpageCloudIdentity,
    titleSettings: async () => {
      const sessions = await appSettingsService.get('sessions')
      return { model: sessions.titleModel, instructions: sessions.titleInstructions }
    },
    titleState: sessionTitleIsFallback,
    applyTitle: applyGeneratedTitle,
  })
  sessionEvents.on('session:created', (session) => sessionTitleNamer.sessionCreated(session))
  onSessionpageAgentProvisioned((event) => {
    void sessionTitleNamer.agentProvisioned(event.sessionId, event.agentUserId).catch((error: unknown) => {
      createLogger('session-title-namer').error({ sessionId: event.sessionId, err: error }, 'session title: namer crashed')
    })
  })
}
