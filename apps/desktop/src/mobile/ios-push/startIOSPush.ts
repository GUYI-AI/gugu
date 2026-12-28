import { Capacitor, registerPlugin } from '@capacitor/core'
import { platform } from '@/platform'
import { iosPushReleaseEntry } from '@/platform/mobileRuntimeRegistry'
import { readDevicePreferences, subscribeDevicePreferences } from '@/lib/devicePreferences'
import { rendererLogger } from '@/lib/log'
import { UI_EVENTS } from '@/lib/uiEvents'
import { chatDb } from '@/lib/supabase'
import { getIOSOwnerPublicationSnapshot, subscribeIOSOwnerPublication } from '../ios-runtime/startIOSOwnerPublication'
import { sameIOSBinding } from '../ios-host/iosAgentClient'
import { iosHostRuntime } from '../ios-host/iosHostRuntime'
import type { IOSHostRuntimeSnapshot } from '../ios-host/iosHostRuntimeStore'
import type { IOSOwnerBinding } from '../ios-runtime/iosOwnerClient'

const native = registerPlugin<{
  suspend(): Promise<void>
  configure(input: { expectedBinding: IOSOwnerBinding; chatEnabled: boolean; taskEnabled: boolean; chatSoundEnabled: boolean; taskSoundEnabled: boolean }): Promise<void>
  status(input: { expectedBinding: IOSOwnerBinding }): Promise<{ visibleAlertsAllowed: boolean }>
  register(input: { expectedBinding: IOSOwnerBinding }): Promise<unknown>
  leave(input: { expectedBinding: IOSOwnerBinding }): Promise<unknown>
  addListener(event: 'reconcile' | 'tokenChanged' | 'registrationReady', listener: (hint: { ownerId: string; kind: string; chatId?: string }) => void): Promise<{ remove(): Promise<void> }>
}>('GuguPushNotifications')
const log = rendererLogger('ios/push')

function taskPushFlags(settings: IOSHostRuntimeSnapshot['settings']) {
  if (settings.status === 'ready') return settings.meta?.value
  // A new installation can receive chat alerts before it has saved any task preferences.
  if (settings.status === 'unknown' && settings.error?.code === 'settings_unavailable') {
    return { enabled: false, sound: false }
  }
  return null
}

// Another account is taken over the one shown (@@@phone-sign-ins): its registration goes, its login stays. The native
// client refuses the next account's registration while it remembers this one; `leave` forgets it even when the server
// could not be told, which `revoke` does not.
iosPushReleaseEntry.register(async () => {
  if (Capacitor.getPlatform() !== 'ios' || !Capacitor.isPluginAvailable('GuguPushNotifications')) return
  const owner = getIOSOwnerPublicationSnapshot()
  if (owner.status === 'ready' && owner.binding) await native.leave({ expectedBinding: owner.binding })
})

export function startIOSPush(): () => void {
  if (Capacitor.getPlatform() !== 'ios' || !Capacitor.isPluginAvailable('GuguPushNotifications')) return () => {}
  let active = true
  let epoch = 0
  let signature = ''
  let flight = Promise.resolve()
  const wake = () => window.dispatchEvent(new Event('gugu:ios-push-reconcile'))
  const synchronize = (force = false) => {
    const owner = getIOSOwnerPublicationSnapshot()
    const host = iosHostRuntime.getSnapshot()
    const chat = readDevicePreferences()
    const task = taskPushFlags(host.settings)
    const binding = owner.status === 'ready' && sameIOSBinding(owner.binding, host.binding) ? owner.binding : null
    const key = JSON.stringify([binding, task, chat, owner.status])
    if (!force && key === signature) return
    signature = key
    const current = ++epoch
    if (!binding || !task) {
      void native.suspend().catch(() => log.error({}, 'Cannot withdraw notification authority'))
      return
    }
    const valid = () => active && current === epoch && getIOSOwnerPublicationSnapshot().status === 'ready'
      && sameIOSBinding(getIOSOwnerPublicationSnapshot().binding, binding)
    flight = flight.catch(() => undefined).then(async () => {
      if (!valid()) return
      await native.configure({ expectedBinding: binding, chatEnabled: chat.chatMessages, chatSoundEnabled: chat.chatSound,
        taskEnabled: task.enabled, taskSoundEnabled: task.sound })
      if (!valid()) return
      const status = await native.status({ expectedBinding: binding })
      if (valid() && status.visibleAlertsAllowed) await native.register({ expectedBinding: binding })
    }).catch(() => { if (valid()) log.error({}, 'Notification registration is unavailable; retry on foreground') })
  }
  const stops = [subscribeIOSOwnerPublication(() => synchronize()), iosHostRuntime.subscribe(() => synchronize()),
    subscribeDevicePreferences(() => synchronize()), platform.subscribeAppForeground(() => { wake(); synchronize(true) },
      () => log.error({}, 'Cannot observe notification foreground recovery'))]
  const listener = native.addListener('reconcile', (hint) => {
    const owner = getIOSOwnerPublicationSnapshot()
    if (!active || owner.status !== 'ready' || owner.binding?.ownerId !== hint.ownerId) return
    wake()
    if (hint.kind !== 'opened' || !hint.chatId) return
    const current = epoch
    // Canonical membership/RLS read precedes the normal application's route.
    void Promise.resolve(chatDb.from('chats').select('id').eq('id', hint.chatId).maybeSingle()).then(({ data, error }) => {
      if (!error && data && active && epoch === current && getIOSOwnerPublicationSnapshot().binding?.ownerId === hint.ownerId) {
        window.dispatchEvent(new CustomEvent(UI_EVENTS.notificationClicked, { detail: { chatId: data.id } }))
      }
    }).catch(() => log.error({}, 'Cannot reconcile notification destination'))
  }).catch(() => { log.error({}, 'Cannot observe notification reconciliation'); return null })
  const tokenListener = native.addListener('tokenChanged', () => synchronize(true)).catch(() => { log.error({}, 'Cannot observe APNs token rotation'); return null })
  stops.push(() => { void tokenListener.then(handle => handle?.remove()).catch(() => undefined) })
  const readyListener = native.addListener('registrationReady', () => {
    if (active) synchronize(true)
  }).catch(() => { log.error({}, 'Cannot observe notification cleanup'); return null })
  stops.push(() => { void readyListener.then(handle => handle?.remove()).catch(() => undefined) })
  const permissionChanged = () => synchronize(true)
  window.addEventListener('gugu:ios-push-permission', permissionChanged)
  stops.push(() => window.removeEventListener('gugu:ios-push-permission', permissionChanged))
  synchronize()
  wake()
  return () => { active = false; ++epoch; stops.forEach(stop => stop()); void listener.then(handle => handle?.remove()).catch(() => undefined) }
}
