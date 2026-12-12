import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { egress } from '@gugu/core/shared/egress'
import { platform } from '../../platform'
import { eventsChannel } from '../chatChannelNames'
import { rendererLogger } from '../log'
import { getRendererAccessToken, observeRendererSession } from '../sessionPublication'
import { dataClient } from '../supabase'
import { createChannels } from './channels'
import { createClock, requests } from './clock'
import { link, signInExpired } from './link'

/** This document's one connection: the link, the retry clock, and the channels, on the client all data goes through. */
const channels = createChannels({
  realtime: dataClient.realtime, link,
  // 10 s at the longest: after a long break with nothing else asking, its turns (@@@probe) are how the link is found again.
  socketClock: createClock(link.online, [1_000, 2_000, 5_000, 10_000], link.onOnline),
  joinClock: requests, token: getRendererAccessToken, expired: signInExpired,
  // Answered by the sign-in service without sign-in or key, 107 bytes, no cache headers; asked never to come from one.
  probe: signal => egress.fetch(new URL('/auth/v1/health', getSupabaseUrl()), { cache: 'no-store', signal }),
})
observeRendererSession(channels.credentialChanged)
channels.credentialChanged()

export const { listen, send, stands, settled, answering, onSettled, onAnswered } = channels

/** Listen to one event of a topic; `onStood` each time its channel stands, with whether it did before for this listener:
 * what changed while it did not was told to nobody. */
export function listenTo(topic: string, event: string, onEvent: (payload: unknown) => void, onStood?: (again: boolean) => void): () => void {
  let again = false
  return listen(topic, event, onEvent, (state) => {
    if (state !== 'stood') return
    onStood?.(again)
    again = true
  })
}

/** One event of the account's own topic. */
export const listenAccount = (userId: string, event: string, onEvent: (payload: unknown) => void, onStood?: (again: boolean) => void): () => void =>
  listenTo(eventsChannel(userId), event, onEvent, onStood)

let following = false
/** Hear the OS and the person: the only place in this document that does so for the connection. From the app's entry. */
export function followConnection(): void {
  if (following) return
  following = true
  window.addEventListener('online', () => link.os(true))
  window.addEventListener('offline', () => link.os(false))
  // Woken from sleep, or focused: the socket is looked at. It is no return, the person may never have left.
  platform.subscribeAppForeground(channels.appReturned, error => rendererLogger('connection').error({ error }, 'app foreground subscription failed'))
  platform.subscribeHostCloudAnswers?.(served => link.request()(served ? 'served' : 'answered'))
  // A return: the person left (the desktop's @@@app-presence, where switching between Gugu's windows is no leaving; a
  // phone's app state; elsewhere the page hidden) and came back.
  const host = platform.subscribeAppPresence ?? platform.subscribeAppActive
  let away = !host && document.visibilityState === 'hidden'
  // On a desktop a person may look at a window without being in it, and nothing here says that it cannot be seen.
  link.waitsWhile(() => !!platform.subscribeAppPresence || !away)
  const follow = (present: boolean): void => {
    const back = present && away
    away = !present
    if (back) { channels.appReturned(); link.appReturned() }
  }
  if (host) host(follow)
  else document.addEventListener('visibilitychange', () => follow(document.visibilityState !== 'hidden'))
}
