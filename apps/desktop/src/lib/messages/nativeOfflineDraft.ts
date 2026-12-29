import { subscribeSet } from '@gugu/core/shared/subscribeSet';
import { nativePromptDigest } from '@gugu/session-core/acp/native-prompt'
import { state } from '../outbox/kinds/sessionInput'
import { clearViewState, readViewState, writeViewState, type ViewPanel } from '../viewStateTable'
import { i18n } from '@/i18n/runtime'

// A task session's unsent input, per account, device and session: in the view-state table (panel `draft`, the same caps as
// a chat's), from the first frame.
const listeners = new Set<() => void>()
export function subscribeNativeOfflineDraft(listener: () => void): () => void {
  return subscribeSet(listeners, listener);
}
const draftOf = (accountId: string, deviceId: string, sessionId: string): ViewPanel =>
  ({ conversation: `task:${deviceId}/${sessionId}`, panel: 'draft', account: accountId })
const panel = (deviceId: string | null, sessionId: string) => {
  const own = state()
  return own.valid() && own.accountId ? draftOf(own.accountId, deviceId ?? 'local', sessionId) : null
}

// Kept in localStorage before the table (`gugu.native-offline-draft:<account>/<device>/<session>`): moved over once, when
// this module loads, then removed there.
const LEGACY_PREFIX = 'gugu.native-offline-draft:'
if (typeof localStorage !== 'undefined') {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((key): key is string => !!key?.startsWith(LEGACY_PREFIX))
  for (const key of keys) {
    const [accountId, deviceId, ...session] = key.slice(LEGACY_PREFIX.length).split('/')
    const text = localStorage.getItem(key)
    if (accountId && deviceId && session.length && text) writeViewState(draftOf(accountId, deviceId, session.join('/')), { text })
  }
  // Once all are in, every old key goes: the table holds what its caps allow.
  for (const key of keys) localStorage.removeItem(key)
}

// The view-state cache replaces the entry on every write, including editing back to the same words.
export function nativeDraftSnapshot(deviceId: string | null, sessionId: string) {
  const id = panel(deviceId, sessionId)
  const saved = id && readViewState<{ text: string; version: string }>(id)
  return saved?.text ? saved : undefined
}
export function readNativeOfflineDraft(deviceId: string | null, sessionId: string): string {
  return nativeDraftSnapshot(deviceId, sessionId)?.text ?? ''
}
// A cleared slot has no text on disk. While the renderer lives an old initial host snapshot must not refill it.
export function settledNativeSeed(device: string | null, session: string) {
  const id = panel(device, session)
  const digest = id && readViewState<{ digest: string }>({ ...id, persist: false }).digest
  return digest ? (text: string) => nativePromptDigest(text) === digest : undefined
}
export function writeNativeOfflineDraft(deviceId: string | null, sessionId: string, text: string, version: string = crypto.randomUUID()): void {
  const id = panel(deviceId, sessionId)
  if (!id) throw new Error(i18n.t('composer.sessionInput.accountNotReady', { ns: 'messaging' }))
  if (settledNativeSeed(deviceId, sessionId)) clearViewState({ ...id, persist: false })
  if (text) writeViewState(id, { text, version })
  else clearViewState(id)
  for (const listener of [...listeners]) listener()
}

// A failed send's words, back in front of what its slot holds now, under the account and device it left from.
export function returnNativeDraft(account: string, device: string | null, session: string, text: string): void {
  const id = draftOf(account, device ?? 'local', session)
  const saved = readViewState<{ text?: string }>(id).text ?? ''
  clearViewState({ ...id, persist: false })
  writeViewState(id, { text: saved.trim() ? `${text}\n${saved}` : text, version: crypto.randomUUID() })
  for (const listener of [...listeners]) listener()
}

// Only moving an unchanged revision redirects its acceptance, even if a different pane moved it.
// No list of sessions or copy of the draft text: the pointer dies with the snapshots.
type Draft = NonNullable<ReturnType<typeof nativeDraftSnapshot>>
const moved = new WeakMap<Draft, { device: string | null; version: string }>()
export function moveNativeDraft(from: string | null, to: string | null, session: string, saved: Draft) {
  if (!saved.text) return
  const address = moved.get(saved) ?? { device: to, version: saved.version ?? crypto.randomUUID() }
  writeNativeOfflineDraft(to, session, saved.text, address.version)
  const next = nativeDraftSnapshot(to, session)
  if (next?.version !== address.version) return
  address.device = to
  moved.set(saved, address)
  moved.set(next, address)
  writeNativeOfflineDraft(from, session, '')
}

// Legacy rows have no version field. The cache keeps the original object until the next edit.
export function clearCapturedNativeDraft(account: string, device: string | null, session: string, submitted: Draft | string) {
  const address = typeof submitted === 'string' ? undefined : moved.get(submitted)
  const version = address?.version ?? (typeof submitted === 'string' ? submitted : submitted.version ?? submitted)
  const id = draftOf(account, (address ? address.device : device) ?? 'local', session)
  const current = readViewState<{ version: string; text: string }>(id)
  if (!current.text || (current.version ?? current) !== version) return false
  writeViewState({ ...id, persist: false }, { digest: nativePromptDigest(current.text) })
  clearViewState(id)
  for (const listener of [...listeners]) listener()
  return true
}
