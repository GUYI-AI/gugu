import {
  discloseInboxRowsFailed,
  DisclosedFailure,
  markInboxRowsRead,
  closeInboxRows,
} from '@gugu/core/local/agent/agentInboxReader'
import { emdashAgentRegistry } from './emdash-agent-registry'
import type { createSessionInboxHost } from './inbox-host'

type EmdashBridgeModule = typeof import('./emdash-main-bridge')

export function installSessionLifeSourceHost(
  emdash: EmdashBridgeModule,
  settleSessionLifeSources: ReturnType<typeof createSessionInboxHost>['settleSessionLifeSources'],
): void {
  // @@@sessionpage TASKPAGE-FUSION — hand the session-page delivery target the session backend's control-channel
  // surface, so an agent.deliver addressed to a live session-page agent injects a new ACP turn; a
  // mapped offline target is queued, while transport errors remain fail-loud. Never a pty write.
  emdashAgentRegistry.setBridge(emdash)
  emdash.setSessionLifeSourceHost({
    // The agent accepted the row: its unit's delivery succeeded, whether or not the read receipt then lands.
    markRead: async (row) => {
      emdashAgentRegistry.settleInbox([row])
      await settleSessionLifeSources([row], (agent, sources, deps) =>
        markInboxRowsRead(agent, sources, deps, () => emdash.sessionLife().reconcileRead(row.sessionId, row.seq)))
    },
    // By the row's state: failed and unknown are final (Life never redelivers them) and fail the unit's delivery with what
    // was disclosed, so its command records it; a start failure's rows stay queued and their units wait for the retry.
    reportFailure: async (rows, cause) => {
      for (const [state, outcome] of [['failed', { kind: 'failed', cause }], ['unknown', { kind: 'unknown' }], ['queued', { kind: 'retained' }]] as const) {
        const settled = rows.filter(row => row.state === state)
        await settleSessionLifeSources(settled, async (agent, sources, deps) => {
          const disclosure = await discloseInboxRowsFailed(agent, sources, deps, outcome)
          if (state !== 'queued') emdashAgentRegistry.settleInbox(settled.filter(row => row.sources.some(source => source.agentUserId === agent)), new DisclosedFailure(cause, disclosure))
        })
      }
    },
    // A person let a settled row go: its chats already heard it failed, and no pull may hand it over again.
    letGo: (row) => settleSessionLifeSources([row], (agent, sources, deps) => closeInboxRows(agent, sources, deps, 'let-go')),
    // Its unit's delivery already succeeded at acceptance; only the chats are told.
    reportTurnFailure: (row, cause) => settleSessionLifeSources([row], async (agent, sources, deps) => {
      await discloseInboxRowsFailed(agent, sources, deps, { kind: 'turnFailed', cause })
    }),
  })
}
