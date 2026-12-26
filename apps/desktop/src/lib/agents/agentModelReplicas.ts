import type { SessionpageSessionCreateOptions, SessionpageSessionView } from '@gugu/session-core/session-record/contract'
import { fetchCreateOptions, fetchPhoneCreateOptions } from '@/components/session-watch/sessionpage-rpc'
import { fetchPlatformModelCatalog, fetchSessionCreateModels, readAgentModelSelection, type SessionCreateVia } from '../agentModelSelection'
import { replica } from '../replica'
import { rendererLogger } from '../log'
import { PLATFORM_MODELS_CHANGED_EVENT, platformCatalogStaleChannel } from '@shared/core/agents/platform-model'
import { events } from '@renderer/lib/ipc'

/** The account's platform model catalog. */
export const platformModels = replica({
  name: 'platformCatalog',
  scope: 'account',
  read: () => fetchPlatformModelCatalog(),
  fresh: 5 * 60_000,
  watch: { start: () => followCatalogChanges(() => { void platformModels.refresh() }) },
  // The snapshot keeps the enabled models only: every reader (composer and agent model pickers, settings 「模型」) drops the
  // rest first, and the catalog lists more disabled models than enabled ones (44 rows, 18 enabled, measured 11-22). An
  // enabled model is ~360 B, at most 400 (protocols, per-protocol multipliers, efforts: all drawn by the picker's first
  // frame), so 12 KB holds ~30 of them (18 today: 6.4 KB).
  persist: { maxBytes: 12288, maxEntries: 1, kept: (models) => models.filter((model) => model.enabled) },
})

/**
 * The catalog may have changed: a models-changed signal (#7092), the host saw a ticket refused for its model, or the
 * account's plan changed (#7056: a membership bought on the web; the credits read it on the return, nothing pushes here).
 * ❌ Every focus or return: the catalog read is
 * the costly one, and a return with the same plan changes nothing in it.
 */
export function followCatalogChanges(refresh: () => void): () => void {
  window.addEventListener(PLATFORM_MODELS_CHANGED_EVENT, refresh)
  const stopRefusals = events.on(platformCatalogStaleChannel, () => refresh())
  // Loaded on first use: the billing module (and its credit reads) stays out of this module's importers' graph.
  let stopPlan: (() => void) | null = null
  let stopped = false
  void import('../billing/useSpendingPower').then(
    ({ onPlanChange }) => {
      if (stopped) return
      stopPlan = onPlanChange(() => {
        rendererLogger('model-catalog').info({}, 'the account plan changed: the model catalog is read again')
        refresh()
      })
    },
    (error: unknown) => { rendererLogger('model-catalog').error({ error: String(error) }, 'the billing module could not load: the catalog does not follow plan changes') },
  )
  return () => {
    stopped = true
    window.removeEventListener(PLATFORM_MODELS_CHANGED_EVENT, refresh)
    stopRefusals()
    stopPlan?.()
  }
}

/** What one agent is set to use (desired / applied / the device's refusal), as the cloud row says. */
export const agentModelSelection = replica({
  name: 'agentModelSelection',
  scope: 'account',
  read: (_owner, agentUserId: string) => readAgentModelSelection(agentUserId),
  // The two agents opened last.
  persist: { maxBytes: 1024, maxEntries: 2 },
})

/** The models a harness offers on a machine (per machine × harness × view × model asked about). No push; the last two kept (the pane's first frame). */
export const sessionCreateModels = replica({
  name: 'sessionCreateModels.native-ids', // Do not restore the former account-qualified catalog snapshot.
  scope: 'account',
  networkMode: 'always',
  read: (_owner, deviceId: string, harness: string, sessionView: SessionpageSessionView | null, model: string | null, via: SessionCreateVia) =>
    fetchSessionCreateModels(deviceId, harness, sessionView, model, via),
  fresh: 5 * 60_000,
  persist: { maxBytes: 3072, maxEntries: 2 },
})

/** What a machine offers for a new session. No push: read on open; not kept (its project list grows). */
export const sessionCreateOptions = replica({
  name: 'sessionCreateOptions',
  scope: 'account',
  networkMode: 'always',
  read: (_owner, deviceId: string, via: 'machine' | 'phone'): Promise<SessionpageSessionCreateOptions> =>
    via === 'phone' ? fetchPhoneCreateOptions(deviceId) : fetchCreateOptions(deviceId),
})
