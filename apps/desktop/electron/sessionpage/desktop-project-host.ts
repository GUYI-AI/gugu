import { listAgents } from '@gugu/core'
import type { createAccountAuth } from '../foundation/account'
import { createLogger } from '../lib/logger'
import { onElectronCloudAnswer } from '../supabase'
import { personalAssistantSessionBindings } from './assistant-agent-role'
import { createSessionpageProjectGroupHost } from './sessionpage-project-group-binding'
import { onProjectGroupMappingChanged } from './sessionpage-project-groups'

type EmdashBridge = typeof import('./emdash-main-bridge')

export function installDesktopProjectHost({
  emdash, getSessionpageAuth, localDeviceId,
}: {
  emdash: Pick<EmdashBridge, 'setProjectGroupHost' | 'setAssistantProjectCleanupOwner' |
    'runPendingAssistantProjectCleanup' | 'notifyProjectGroupBindingChanged'>
  getSessionpageAuth: ReturnType<typeof createAccountAuth>['sessionpageAuth']
  localDeviceId: () => Promise<string | null>
}): void {
  // 项目的跨设备身份由宿主的群对照维护；每次写入后通知渲染层重读。
  emdash.setProjectGroupHost(createSessionpageProjectGroupHost({ getAuth: getSessionpageAuth, env: process.env }))
  emdash.setAssistantProjectCleanupOwner(async () => (await getSessionpageAuth())?.userId ?? null, localDeviceId, async () => {
    const auth = await getSessionpageAuth()
    if (!auth) return []
    const bindings = await personalAssistantSessionBindings(auth, await listAgents(process.env, { includeGuests: true }))
    if ((await getSessionpageAuth())?.userId !== auth.userId) throw new Error('Assistant cleanup account changed')
    return bindings
  })
  onElectronCloudAnswer(() => { void emdash.runPendingAssistantProjectCleanup().catch(error =>
    createLogger('assistant-project-cleanup').error({ error: String(error) }, 'Project cleanup remains pending')) })
  onProjectGroupMappingChanged(({ projectId }) => emdash.notifyProjectGroupBindingChanged(projectId))
}
