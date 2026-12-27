import {
  discloseInboxRowsFailed,
  DisclosedFailure,
  markInboxRowsRead,
  settleInboxRowsOnCursor,
  type InboxStartRefusal,
} from '@gugu/core/local/agent/agentInboxReader'
import { emdashAgentRegistry } from './emdash-agent-registry'
import type { createSessionInboxHost } from './inbox-host'

type EmdashBridgeModule = typeof import('./emdash-main-bridge')

export function installSessionLifeSourceHost(
  emdash: EmdashBridgeModule,
  settleSessionLifeSources: ReturnType<typeof createSessionInboxHost>['settleSessionLifeSources'],
  tellSpawner: NonNullable<Parameters<EmdashBridgeModule['setSessionLifeSourceHost']>[0]>['tellSpawner'],
): void {
  // @@@sessionpage TASKPAGE-FUSION — hand the session-page delivery target the session backend's control-channel
  // surface, so an agent.deliver addressed to a live session-page agent injects a new ACP turn; a
  // mapped offline target is queued, while transport errors remain fail-loud. Never a pty write.
  emdashAgentRegistry.setBridge(emdash)
  emdash.setSessionLifeSourceHost({
    tellSpawner,
    // The agent accepted the row: its unit's delivery succeeded, whether or not the read receipt then lands.
    markRead: async (row) => {
      emdashAgentRegistry.settleInbox([row])
      await settleSessionLifeSources([row], markInboxRowsRead)
    },
    // By the row's state: failed and unknown are final (Life never redelivers them) and fail the unit's delivery with what
    // was disclosed, so its command records it; a start failure's rows stay queued and their units wait for the retry.
    reportFailure: async (rows, cause) => {
      // `platformAccessStartError` puts it on the error it throws.
      const refusal = (cause as { data?: InboxStartRefusal } | null)?.data
      const retained = { kind: 'retained' as const, ...(refusal?.said ? { refusal } : {}) }
      for (const [state, outcome] of [['failed', { kind: 'failed', cause }], ['unknown', { kind: 'unknown' }], ['queued', retained]] as const) {
        const settled = rows.filter(row => row.state === state)
        await settleSessionLifeSources(settled, async (agent, sources, deps) => {
          const disclosure = await discloseInboxRowsFailed(agent, sources, deps, outcome)
          if (state !== 'queued') emdashAgentRegistry.settleInbox(settled.filter(row => row.sources.some(source => source.agentUserId === agent)), new DisclosedFailure(cause, disclosure))
        })
      }
    },
    // A person let a settled row go: its chats already heard it failed, and no pull may hand it over again.
    letGo: (row) => settleSessionLifeSources([row], settleInboxRowsOnCursor),
    // Its unit's delivery already succeeded at acceptance; only the chats are told.
    reportTurnFailure: (row, cause) => settleSessionLifeSources([row], async (agent, sources, deps) => {
      await discloseInboxRowsFailed(agent, sources, deps, { kind: 'turnFailed', cause })
    }),
  })
}
