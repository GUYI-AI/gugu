import { listAgents } from '@gugu/core'
import type { createAccountAuth } from '../foundation/account'
import { createLogger } from '../lib/logger'
import { onElectronCloudAnswer } from '../supabase'
import { retiredAssistantSessionBindings } from './retired-assistant'

export function installDesktopProjectHost({
  emdash, getSessionpageAuth, localDeviceId,
}: {
  emdash: Pick<typeof import('./emdash-main-bridge'), 'setAssistantProjectCleanupOwner' | 'runPendingAssistantProjectCleanup'>
  getSessionpageAuth: ReturnType<typeof createAccountAuth>['sessionpageAuth']
  localDeviceId: () => Promise<string | null>
}): void {
  emdash.setAssistantProjectCleanupOwner(async () => (await getSessionpageAuth())?.userId ?? null, localDeviceId, async () => {
    const auth = await getSessionpageAuth()
    if (!auth) return []
    const bindings = await retiredAssistantSessionBindings(auth, await listAgents(process.env, { includeGuests: true }))
    if ((await getSessionpageAuth())?.userId !== auth.userId) throw new Error('Assistant cleanup account changed')
    return bindings
  })
  onElectronCloudAnswer(() => { void emdash.runPendingAssistantProjectCleanup().catch(error =>
    createLogger('assistant-project-cleanup').error({ error: String(error) }, 'Project cleanup remains pending')) })
}
