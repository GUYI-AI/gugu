import { platform } from '../../platform'
import type { TopicPort } from '../listChannels'
import { rendererLogger } from '../log'
import { getRendererAccessToken, observeRendererSession } from '../sessionPublication'
import { dataClient } from '../supabase'
import { createChannels } from './channels'
import { createClock, requests } from './clock'
import { link, signInExpired } from './link'

/** This document's one connection: the link, the retry clock, and the channels, on the client all data goes through. */
const channels = createChannels({
  realtime: dataClient.realtime, link,
  // 10 s at the longest: after a long break with nothing else asking, the socket is how the link is found again.
  socketClock: createClock(link.online, [1_000, 2_000, 5_000, 10_000]),
  joinClock: requests, token: getRendererAccessToken, expired: signInExpired,
})
observeRendererSession(channels.credentialChanged)
channels.credentialChanged()

export const { listen, send, stands, onSettled } = channels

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

/** The account's own events topic, where everything about the account that is no message comes. */
export const listenAccount = (userId: string, event: string, onEvent: (payload: unknown) => void, onStood?: (again: boolean) => void): () => void =>
  listenTo(`gugu:user:${userId}:events`, event, onEvent, onStood)

/** As the list's and the conversations' channels take them. */
export const topics: TopicPort<unknown> = {
  subscribe: (topic, event, onEvent, { onSubscribed }) => listenTo(topic, event, onEvent, onSubscribed),
  unsubscribe: stop => (stop as () => void)(),
}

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
  let away = false
  const follow = (present: boolean): void => {
    const back = present && away
    away = !present
    if (back) { channels.appReturned(); link.appReturned() }
  }
  const host = platform.subscribeAppPresence ?? platform.subscribeAppActive
  if (host) host(follow)
  else document.addEventListener('visibilitychange', () => follow(document.visibilityState !== 'hidden'))
}
