import { listAgents } from '@gugu/core/local/state/agents';
import { agentsForOwner } from '@gugu/core/local/state/agentOwner';
import {
  agentInstructionsBlock, instructionsSessionKnown, instructionsTold, readAgentInstructions, recordInstructionsQueued,
} from '@gugu/core/local/agent/agentInstructions';
import { getAcpRuntimeClient } from '../acp/runtime-process/host';
import { SESSIONPAGE_SESSION_CACHE_KEY } from '@main/core/sessionpage/sessionpage-session-agent';
import { buildSystemNoticeEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { nativePromptDigest } from '@gugu/session-core/acp/native-prompt';
import { randomUUID } from 'node:crypto';
import { log } from '@main/lib/logger';

// A turn that carried them makes them told: `noteInstructionsCarried` (instructions-turns.ts).
/** One slot in the session's next turn: a later save replaces what an earlier one handed over and no turn carried yet. */
const TURN_CONTEXT_KEY = 'gugu-owner-instructions';

/**
 * @@@instructions-push — saved instructions reach the agent's live session with its next turn, whatever starts it: a
 * delivery, or the owner typing in the session itself (which no inbox read sees). The save hands them over once
 * (`announceSession` turn context); no turn reads anything for them. A session not live here (not started, a terminal
 * session) is not reached: its session start reads them, and a delivery to it tells changed ones (agentInboxReader).
 */
export async function pushInstructionsToSession(agentUserId: string): Promise<void> {
  if (!instructionsSessionKnown(agentUserId)) return;
  const now = await readAgentInstructions(agentUserId);
  const block = agentInstructionsBlock(now, instructionsTold(agentUserId));
  if (!block) return;
  const sessionId = await sessionOf(agentUserId);
  if (!sessionId) return;
  // From Gugu, as its notices to a session are. It rides on the wire only: no timeline row shows it (`TURN_CONTEXT_SENT`).
  const text = buildSystemNoticeEnvelope({ messageId: randomUUID(), content: block, at: new Date().toISOString() });
  const { delivered } = await (await getAcpRuntimeClient()).announceSession({ sessionId, turnContext: { key: TURN_CONTEXT_KEY, text } });
  if (delivered) recordInstructionsQueued(agentUserId, now.hash, nativePromptDigest(text));
  log.info('Owner instructions: handed to the session for its next turn', { agentUserId, sessionId, delivered });
}

async function sessionOf(agentUserId: string): Promise<string | null> {
  const rows = agentsForOwner(await listAgents(process.env), null).filter(agent => agent.gugu_user_id === agentUserId);
  const sessionId = rows[0]?.cache?.[SESSIONPAGE_SESSION_CACHE_KEY];
  return typeof sessionId === 'string' && sessionId ? sessionId : null;
}
