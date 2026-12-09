import { dataClient } from '../supabase'
import { ensureRealtimeAuth, onRealtimeAuthPushed } from '../realtimeSessionManager'
import { admitJoin, forgetChannel, noteChannel, noteJoining, onLink } from '../connection/connectionOwner'

export type ManagedRealtimeChannel = ReturnType<typeof dataClient.channel>
type ManagedRealtimeChannelFactory = () => ManagedRealtimeChannel

type RealtimeChannelStatus =
  | 'authenticating'
  | 'subscribing'
  | 'subscribed'
  | 'reconnecting'
  | 'auth_error'
  | 'error'
  | 'closed'

type RealtimeChannelRegistryEntry = {
  id: string
  label: string
  status: RealtimeChannelStatus
  lastError: string | null
  createdAt: number
  updatedAt: number
  receivedBroadcastCount: number
  lastBroadcastEvent: string | null
  lastBroadcastPayloadJson: string | null
  broadcastEventCounts: Record<string, number>
  lastBroadcastPayloadJsonByEvent: Record<string, string>
}

type SubscribeAuthenticatedRealtimeChannelOptions = {
  shouldSubscribe?: () => boolean
  onSubscribed?: () => void
  onStatus?: (status: string, error?: Error) => void
}

export type PrivateTopicHandle = {
  topic: string
  eventName: string
  listenerId: number
}

type PrivateUserEventBusOptions = {
  onSubscribed?: () => void
}

type InternalRealtimeChannelRegistryEntry = RealtimeChannelRegistryEntry & {
  channel: ManagedRealtimeChannel
  createChannel: ManagedRealtimeChannelFactory
  shouldSubscribe: () => boolean
  onSubscribed: () => void
  onStatus: (status: string, error?: Error) => void
  debugEmitStatus: ((status: string, error?: Error) => void) | null
}

/** One private Realtime topic (`gugu:user:<id>:events`, `user:<id>`, `chat:<id>`, `chat:<id>:head`): one physical
 * channel, any number of removable app listeners per event. */
type PrivateTopicBus = {
  topic: string
  channel: ManagedRealtimeChannel | null
  status: RealtimeChannelStatus
  listeners: Map<string, Map<number, (payload: unknown) => void>>
  onSubscribed: Map<number, () => void>
}

const registry = new Map<string, InternalRealtimeChannelRegistryEntry>()
const channelIds = new WeakMap<object, string>()
const privateTopicBuses = new Map<string, PrivateTopicBus>()
let nextChannelId = 1
let nextPrivateUserEventBusListenerId = 1

// @@@one-channel-clock - Phoenix is the one clock for channels (SPEC §2.2/§2.3): it rejoins an errored or timed-out
// channel on its own rejoin timer (1/2/5/10 s) and whenever the socket reopens, with its own 10 s join timeout. While the
// socket is down, Phoenix keeps each channel and anything pushed waits in the socket's buffer, so this registry never
// replaces a channel then. A channel is replaced only where Phoenix cannot rejoin it: the server closed it (CLOSED), or its
// token never reached the socket (auth_error); that happens when the credential is pushed or the link is back, never on a
// timer of ours.
const socketOpen = (): boolean => dataClient.realtime.isConnected()
// @@@dev-realtime-payload-debug - Payload snapshots prove recovery in YATU but must not ship in production memory.
const SHOULD_RECORD_REALTIME_BROADCAST_DEBUG = import.meta.env.DEV

const needsNewChannel = (entry: InternalRealtimeChannelRegistryEntry): boolean =>
  entry.status === 'auth_error' || (entry.status === 'error' && entry.lastError === 'CLOSED')
const replaceDropped = () => {
  for (const [id, entry] of registry.entries()) if (needsNewChannel(entry)) retryNow(id)
}
onRealtimeAuthPushed(replaceDropped)

// Link back (connection owner): channels Phoenix cannot rejoin are replaced now; the owner itself probes the socket.
// Hooked with the first channel, so importing this module installs nothing.
let linkHooked = false
function hookLink(): void {
  if (linkHooked) return
  linkHooked = true
  onLink((link) => { if (link === 'up') replaceDropped() })
}

export function subscribePrivateUserEventBus(
  userId: string,
  eventName: string,
  onEvent: (payload: unknown) => void,
  options: PrivateUserEventBusOptions = {},
): PrivateTopicHandle {
  return subscribePrivateTopic(`gugu:user:${userId}:events`, eventName, onEvent, options)
}

export { unsubscribePrivateTopic as unsubscribePrivateUserEventBus, type PrivateTopicHandle as PrivateUserEventBusHandle }

/** Listen to one event of a private topic; the topic's channel is opened with its first listener and closed with its last. */
export function subscribePrivateTopic(
  topic: string,
  eventName: string,
  onEvent: (payload: unknown) => void,
  options: PrivateUserEventBusOptions = {},
): PrivateTopicHandle {
  const bus = getOrCreatePrivateTopicBus(topic)
  const listenerId = nextPrivateUserEventBusListenerId
  nextPrivateUserEventBusListenerId += 1
  const listeners = bus.listeners.get(eventName) ?? new Map<number, (payload: unknown) => void>()
  listeners.set(listenerId, onEvent)
  bus.listeners.set(eventName, listeners)
  if (options.onSubscribed) bus.onSubscribed.set(listenerId, options.onSubscribed)
  if (bus.status === 'subscribed') {
    queueMicrotask(() => {
      if (bus.onSubscribed.get(listenerId) === options.onSubscribed) options.onSubscribed?.()
    })
  }
  return { topic, eventName, listenerId }
}

export function unsubscribePrivateTopic(handle: PrivateTopicHandle): void {
  const bus = privateTopicBuses.get(handle.topic)
  if (!bus) return
  const listeners = bus.listeners.get(handle.eventName)
  listeners?.delete(handle.listenerId)
  if (listeners?.size === 0) bus.listeners.delete(handle.eventName)
  bus.onSubscribed.delete(handle.listenerId)
  if (privateTopicListenerCount(bus) > 0) return
  if (bus.channel) unsubscribeAuthenticatedRealtimeChannel(bus.channel)
  privateTopicBuses.delete(handle.topic)
}

function getOrCreatePrivateTopicBus(topic: string): PrivateTopicBus {
  const existing = privateTopicBuses.get(topic)
  if (existing) return existing
  const bus: PrivateTopicBus = {
    topic,
    channel: null,
    status: 'authenticating',
    listeners: new Map<string, Map<number, (payload: unknown) => void>>(),
    onSubscribed: new Map<number, () => void>(),
  }
  privateTopicBuses.set(topic, bus)
  subscribeAuthenticatedRealtimeChannel(
    () => createPrivateTopicPhysicalChannel(bus),
    topic,
    {
      shouldSubscribe: () => privateTopicBuses.get(topic) === bus,
      onStatus: (status) => {
        const current = privateTopicBuses.get(topic)
        if (current !== bus) return
        if (status === 'SUBSCRIBED' || String(status).endsWith('.SUBSCRIBED')) return
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') current.status = 'error'
        if (status === 'CLOSED') current.status = 'closed'
      },
      onSubscribed: () => {
        const current = privateTopicBuses.get(topic)
        if (current !== bus) return
        current.status = 'subscribed'
        current.onSubscribed.forEach((callback) => callback())
      },
    },
  )
  return bus
}

function createPrivateTopicPhysicalChannel(bus: PrivateTopicBus): ManagedRealtimeChannel {
  const { topic } = bus
  const channel = dataClient.channel(topic, { config: { private: true, broadcast: { self: false, ack: true } } })
  bus.channel = channel
  // @@@shared-user-event-bus - Supabase channels do not expose per-callback off; keep one wildcard physical channel and dispatch into removable app listeners.
  channel.on('broadcast', { event: '*' }, (payload: { event?: string; payload?: unknown } | null | undefined) => {
    if (typeof payload?.event !== 'string' || !payload.event) return
    const eventName = payload.event
    // Listeners receive the event's inner payload, matching the old per-event channel callbacks.
    const eventPayload = Object.prototype.hasOwnProperty.call(payload, 'payload') ? payload.payload : payload
    if (SHOULD_RECORD_REALTIME_BROADCAST_DEBUG) {
      recordRealtimeChannelBroadcast(channel, eventName, eventPayload)
    }
    privateTopicBuses.get(topic)?.listeners.get(eventName)?.forEach((listener) => listener(eventPayload))
  })
  return channel
}

function privateTopicListenerCount(bus: PrivateTopicBus): number {
  let count = 0
  bus.listeners.forEach((listeners) => {
    count += listeners.size
  })
  return count
}

export function subscribeAuthenticatedRealtimeChannel(
  channelOrFactory: ManagedRealtimeChannel | ManagedRealtimeChannelFactory,
  label: string,
  options: SubscribeAuthenticatedRealtimeChannelOptions = {},
): ManagedRealtimeChannel {
  const createChannel =
    typeof channelOrFactory === 'function' ? channelOrFactory : () => channelOrFactory
  const channel = createChannel()
  const shouldSubscribe = options.shouldSubscribe ?? (() => true)
  const onSubscribed = options.onSubscribed ?? (() => undefined)
  const onStatus = options.onStatus ?? (() => undefined)
  const id = ensureRegistryEntry(channel, label, createChannel, shouldSubscribe)
  const entry = registry.get(id)
  if (entry) {
    entry.createChannel = createChannel
    entry.shouldSubscribe = shouldSubscribe
    entry.onSubscribed = onSubscribed
    entry.onStatus = onStatus
  }
  subscribeRegistryEntry(id, 'authenticating')
  return channel
}

function subscribeRegistryEntry(id: string, pendingStatus: RealtimeChannelStatus): void {
  const entry = registry.get(id)
  if (!entry) return
  setRegistryStatus(id, pendingStatus, entry.lastError)
  void ensureRealtimeAuth()
    .then(() => {
      const current = registry.get(id)
      if (!current || !current.shouldSubscribe() || current.status === 'closed') return
      setRegistryStatus(id, 'subscribing')
      noteJoining(current.label)
      const channel = current.channel
      const handleSubscribeStatus = (status: string, error?: Error) => {
        const active = registry.get(id)
        if (!active || active.channel !== channel) return
        active.onStatus(status, error)
        if (status === 'SUBSCRIBED' || String(status).endsWith('.SUBSCRIBED')) {
          setRegistryStatus(id, 'subscribed')
          noteChannel(current.label, 'stood')
          registry.get(id)?.onSubscribed()
          return
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          const latestStatus = registry.get(id)?.status
          if (status === 'CLOSED' && (latestStatus === 'reconnecting' || latestStatus === 'closed')) return
          // A join answered with an error over an open socket is the server refusing it; an error without that is the
          // socket going away. Either way Phoenix rejoins it (@@@one-channel-clock); only CLOSED needs a new channel.
          const refused = status === 'CHANNEL_ERROR' && !!error && socketOpen()
          setRegistryStatus(id, 'error', status)
          noteChannel(current.label, refused ? 'refused' : status === 'TIMED_OUT' ? 'timed-out' : 'fell')
          if (status === 'CLOSED') forgetChannel(current.label) // Phoenix will not rejoin it; its replacement joins anew
          console.error(`[Realtime] ${current.label} subscribe status: ${status}`, error ?? '')
        }
      }
      const subscribing = registry.get(id)
      if (subscribing) subscribing.debugEmitStatus = handleSubscribeStatus
      gateJoins(channel, current.label)
      channel.subscribe(handleSubscribeStatus)
    })
    .catch((error: unknown) => {
      setRegistryStatus(id, 'auth_error', errorMessage(error))
      forgetChannel(entry.label) // no join was sent; the token push replaces it
      console.error(`[Realtime] ${entry.label} auth error`, error)
    })
}

/** 交回的 promise 在这条退完(或退失败)时落定 —— 同名 topic 要等它退完再订(realtime-js 在那之前会把正在退的交回来)。 */
/**
 * @@@join-gate — every join of this channel goes through the owner's gate (`admitJoin`). Phoenix sends a join only from
 * `Channel.rejoin()`, which three places call: `join()` (our subscribe), the socket's open for an errored channel, and the
 * channel's rejoin timer after an error or a timeout (@supabase/phoenix 0.4.0 assets/js/phoenix/channel.js:46-53, 96-103,
 * 292-297). This reaches past realtime-js (`channelAdapter.channel`); tests/unit/desktop/lib/joinGate.test.ts counts the
 * joins at the socket, so a library that sends one another way fails it instead of passing the gate by.
 */
function gateJoins(channel: ManagedRealtimeChannel, topic: string): void {
  const phoenix = (channel as unknown as { channelAdapter: { channel: { rejoin: (timeout?: number) => void } } }).channelAdapter.channel
  const rejoin = phoenix.rejoin.bind(phoenix)
  phoenix.rejoin = (timeout) => admitJoin(topic, () => rejoin(timeout))
}

export function unsubscribeAuthenticatedRealtimeChannel(channel: ManagedRealtimeChannel): Promise<void> {
  const id = channelIds.get(channel as object)
  if (id) {
    setRegistryStatus(id, 'closed')
    const entry = registry.get(id)
    if (entry) forgetChannel(entry.label)
    const channelToRemove = entry?.channel ?? channel
    try {
      // @@@owner-handle-cleanup - owners may hold the original channel while recovery has swapped in a fresh physical channel; cleanup must remove the registry's current channel.
      const result = dataClient.removeChannel(channelToRemove)
      return Promise.resolve(result)
        .then((status) => {
          if (status === 'ok') {
            registry.delete(id)
            return
          }
          markRemoveChannelFailure(id, entry?.label ?? id, status)
        })
        .catch((error: unknown) => {
          markRemoveChannelFailure(id, entry?.label ?? id, error)
        })
    } catch (error) {
      markRemoveChannelFailure(id, entry?.label ?? id, error)
    }
    return Promise.resolve()
  }
  return Promise.resolve(dataClient.removeChannel(channel)).then(() => undefined, () => undefined)
}

function markRemoveChannelFailure(id: string, label: string, error: unknown): void {
  console.error(`[Realtime] ${label} removeChannel failed`, error)
  setRegistryStatus(id, 'error', errorMessage(error))
}

export function listRealtimeChannelRegistry(): RealtimeChannelRegistryEntry[] {
  return Array.from(registry.values()).map(publicRealtimeChannelEntry)
}

function publicRealtimeChannelEntry(entry: InternalRealtimeChannelRegistryEntry): RealtimeChannelRegistryEntry {
  return {
    id: entry.id,
    label: entry.label,
    status: entry.status,
    lastError: entry.lastError,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    receivedBroadcastCount: entry.receivedBroadcastCount,
    lastBroadcastEvent: entry.lastBroadcastEvent,
    lastBroadcastPayloadJson: entry.lastBroadcastPayloadJson,
    broadcastEventCounts: { ...entry.broadcastEventCounts },
    lastBroadcastPayloadJsonByEvent: { ...entry.lastBroadcastPayloadJsonByEvent },
  }
}

export function _resetRealtimeChannelRegistryForTesting(): void {
  registry.clear()
  privateTopicBuses.clear()
  nextChannelId = 1
  nextPrivateUserEventBusListenerId = 1
}

function ensureRegistryEntry(
  channel: ManagedRealtimeChannel,
  label: string,
  createChannel: ManagedRealtimeChannelFactory,
  shouldSubscribe: () => boolean,
  onSubscribed: () => void = () => undefined,
  onStatus: (status: string, error?: Error) => void = () => undefined,
): string {
  const existing = channelIds.get(channel as object)
  if (existing) return existing
  hookLink()
  const id = `rt-${nextChannelId}`
  nextChannelId += 1
  const now = Date.now()
  channelIds.set(channel as object, id)
  registry.set(id, {
    id,
    label,
    status: 'authenticating',
    lastError: null,
    createdAt: now,
    updatedAt: now,
    channel,
    createChannel,
    shouldSubscribe,
    onSubscribed,
    onStatus,
    debugEmitStatus: null,
    receivedBroadcastCount: 0,
    lastBroadcastEvent: null,
    lastBroadcastPayloadJson: null,
    broadcastEventCounts: {},
    lastBroadcastPayloadJsonByEvent: {},
  })
  return id
}

function recordRealtimeChannelBroadcast(
  channel: ManagedRealtimeChannel,
  eventName: string,
  payload: unknown,
): void {
  const id = channelIds.get(channel as object)
  if (!id) return
  const entry = registry.get(id)
  if (!entry) return
  const payloadJson = stringifyRealtimePayloadForDebug(payload)
  registry.set(id, {
    ...entry,
    receivedBroadcastCount: entry.receivedBroadcastCount + 1,
    lastBroadcastEvent: eventName,
    lastBroadcastPayloadJson: payloadJson,
    broadcastEventCounts: { ...entry.broadcastEventCounts, [eventName]: (entry.broadcastEventCounts[eventName] ?? 0) + 1 },
    lastBroadcastPayloadJsonByEvent: { ...entry.lastBroadcastPayloadJsonByEvent, [eventName]: payloadJson },
    updatedAt: Date.now(),
  })
}

function stringifyRealtimePayloadForDebug(payload: unknown): string {
  try {
    return (JSON.stringify(payload) as string | undefined) ?? 'null'
  } catch (error) {
    return `[unserializable:${errorMessage(error)}]`
  }
}

export function debugEmitRealtimeChannelStatus(
  idOrLabel: string,
  status: string,
  errorText?: string,
): RealtimeChannelRegistryEntry {
  const entry = registry.get(idOrLabel)
    ?? Array.from(registry.values()).find((candidate) => candidate.label === idOrLabel)
  if (!entry) throw new Error(`Realtime channel not found: ${idOrLabel}`)
  if (status === 'auth_error') {
    // @@@debug-auth-error-injection - Supabase does not emit this subscribe status; real auth failures enter the auth boundary catch.
    setRegistryStatus(entry.id, 'auth_error', errorText ?? 'auth_error')
    const updated = registry.get(entry.id)
    if (!updated) throw new Error(`Realtime channel disappeared after debug status: ${entry.label}`)
    return publicRealtimeChannelEntry(updated)
  }
  if (!entry.debugEmitStatus) throw new Error(`Realtime channel has no active subscribe handler: ${entry.label}`)
  entry.debugEmitStatus(status, errorText ? new Error(errorText) : undefined)
  const updated = registry.get(entry.id)
  if (!updated) throw new Error(`Realtime channel disappeared after debug status: ${entry.label}`)
  return publicRealtimeChannelEntry(updated)
}

function setRegistryStatus(
  id: string,
  status: RealtimeChannelStatus,
  lastError: string | null = null,
): void {
  const entry = registry.get(id)
  if (!entry) return
  registry.set(id, {
    ...entry,
    status,
    lastError,
    updatedAt: Date.now(),
  })
}

function retryNow(id: string): void {
  const current = registry.get(id)
  if (!current) return
  // @@@closed-is-terminal - unsubscribe sets 'closed' synchronously before its async removeChannel
  if (current.status === 'closed' || !current.shouldSubscribe()) return
  if (!socketOpen()) return // the link coming back replaces it (@@@one-channel-clock)
  setRegistryStatus(id, 'reconnecting', current.lastError)
  void current.channel
    .unsubscribe()
    .catch((error: unknown) => {
      console.error(`[Realtime] ${current.label} retry unsubscribe error`, error)
    })
    .finally(() => {
      const latest = registry.get(id)
      if (!latest || latest.status === 'closed' || !latest.shouldSubscribe()) return
      const channel = latest.createChannel()
      channelIds.set(channel as object, id)
      registry.set(id, {
        ...latest,
        channel,
        debugEmitStatus: null,
      })
      subscribeRegistryEntry(id, 'reconnecting')
    })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
