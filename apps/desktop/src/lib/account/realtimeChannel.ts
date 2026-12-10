import { dataClient } from '../supabase'
import { ensureRealtimeAuth, onRealtimeAuthPushed } from '../realtimeSessionManager'
import { admitJoin, forgetChannel, noteChannel, noteJoining, onSocketOpen } from '../connection/connectionOwner'
import { createReadClock } from '../connection/readClock'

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

type InternalRealtimeChannelRegistryEntry = {
  id: string
  label: string
  status: RealtimeChannelStatus
  lastError: string | null
  channel: ManagedRealtimeChannel
  createChannel: ManagedRealtimeChannelFactory
  shouldSubscribe: () => boolean
  onSubscribed: () => void
  onStatus: (status: string, error?: Error) => void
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

// @@@one-channel-clock - a channel is on one clock at a time (SPEC §2.2/§2.3). Errored or timed out: Phoenix's, which
// rejoins it on its own rejoin timer (1/2/5/10 s) and whenever the socket reopens, with its own 10 s join timeout. While
// the socket is down, Phoenix keeps each channel and anything pushed waits in the socket's buffer, so this registry never
// replaces a channel then. Closed by the server (CLOSED): Phoenix has dropped it, so it is replaced here, on the same steps
// and only while the socket is open; a server that closes instead of answering the join is asked every 10 s, not in a loop. Whether
// it may still be read is the server's answer to that join: a refused one is an errored channel, Phoenix's again. A channel
// whose token never reached the socket (auth_error) is replaced when the credential is pushed. The socket opening replaces
// both now.
const socketOpen = (): boolean => dataClient.realtime.isConnected()

const closedByServer = (entry: InternalRealtimeChannelRegistryEntry | undefined): boolean =>
  entry?.status === 'error' && entry.lastError === 'CLOSED'
const closedClock = createReadClock<string>((id) => { if (closedByServer(registry.get(id))) retryNow(id) }, socketOpen, [1_000, 2_000, 5_000, 10_000])
const replaceUnauthed = () => {
  for (const [id, entry] of registry.entries()) if (entry.status === 'auth_error') retryNow(id)
}
onRealtimeAuthPushed(replaceUnauthed)
onSocketOpen(() => { replaceUnauthed(); closedClock.back() })

/** A channel the server closed waits for an open socket to be replaced; the library no longer counts it as a channel. */
export function closedChannelWaits(): boolean {
  return [...registry.values()].some(closedByServer)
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
        // The library has let go of a channel the server closed: what its unanswered join says later (a timeout) is nothing.
        if (!active || active.channel !== channel || closedByServer(active)) return
        active.onStatus(status, error)
        if (status === 'SUBSCRIBED' || String(status).endsWith('.SUBSCRIBED')) {
          setRegistryStatus(id, 'subscribed')
          closedClock.answered(id)
          noteChannel(current.label, 'stood')
          registry.get(id)?.onSubscribed()
          return
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          const latestStatus = registry.get(id)?.status
          if (status === 'CLOSED' && (latestStatus === 'reconnecting' || latestStatus === 'closed')) return
          // A join answered with an error over an open socket is the server refusing it; an error without that is the
          // socket going away. Either way Phoenix rejoins it; one the server closed is ours to replace (@@@one-channel-clock).
          const refused = status === 'CHANNEL_ERROR' && !!error && socketOpen()
          setRegistryStatus(id, 'error', status)
          // Let go before it is said to have fallen: no join of it is awaited until its replacement's.
          if (status === 'CLOSED') { forgetChannel(current.label); closedClock.failed(id) }
          noteChannel(current.label, refused ? 'refused' : status === 'TIMED_OUT' ? 'timed-out' : 'fell')
          console.error(`[Realtime] ${current.label} subscribe status: ${status}`, error ?? '')
        }
      }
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
    closedClock.forget(id)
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
  const id = `rt-${nextChannelId}`
  nextChannelId += 1
  channelIds.set(channel as object, id)
  registry.set(id, {
    id,
    label,
    status: 'authenticating',
    lastError: null,
    channel,
    createChannel,
    shouldSubscribe,
    onSubscribed,
    onStatus,
  })
  return id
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
  })
}

function retryNow(id: string): void {
  const current = registry.get(id)
  if (!current) return
  // @@@closed-is-terminal - unsubscribe sets 'closed' synchronously before its async removeChannel
  if (current.status === 'closed' || !current.shouldSubscribe()) return
  if (!socketOpen()) return // the socket opening replaces it (@@@one-channel-clock)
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
      })
      subscribeRegistryEntry(id, 'reconnecting')
    })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
