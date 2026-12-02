import type { ChatContext } from '../chat-context';
import { SEGMENTERS, UNIT_REGISTRY } from '../components/engine/unit-registry';
import type { MeasureCtx } from '../core/define';
import type { SegmentCtx } from '../core/units';
import type { ChatMessage, TranscriptTurn } from '../model';
import { trailingActivity } from '../state/agent-activity';
import type { ChatState } from '../state/chat-state';
import { conversationBackgroundOwner } from '../state/conversation-background';
import { BACKGROUND_TASKS_ID, backgroundTasksView, flattenTier, lastConversationMessage } from '../state/flatten';
import { activeTurnWithInputs, type projectPendingMessages } from '../state/pending-prompt';
import type { CommittedBuild } from './committed-tier';

type Units = ReturnType<typeof flattenTier>;
type ActiveTierReads = {
  state: () => ChatState;
  projectedInputs: () => ReturnType<typeof projectPendingMessages>;
  committedBuild: () => CommittedBuild | undefined;
  committedUnits: () => Units;
  segmentCtx: (active: boolean) => SegmentCtx;
  theme: () => ChatContext['theme'];
};

type ActiveRows = {
  at: TranscriptTurn | null;
  pendingPrompt: Parameters<typeof activeTurnWithInputs>[1];
  pendingMessages: Parameters<typeof activeTurnWithInputs>[2];
  condition: ChatState['session']['state']['condition'];
  prevKind: string | undefined;
};

function messageBackgroundOwner(message: ChatMessage, itemId: string): string | null {
  if (message.role === 'assistant' && message.conversationProcess) return itemId;
  // A trailing body bubble owns its background tasks through the process row above it.
  if (message.role === 'assistant' && message.conversationPart === 'body' && message.conversationHead) return message.conversationHead;
  return null;
}

/** Scan the visible tier backwards. `undefined` means no row, `null` means the last row cannot own tasks. */
function backgroundOwnerIn(units: Units, theme: ActiveTierReads['theme'], live = false): string | null | undefined {
  if (theme().layout.agentConversation) return conversationBackgroundOwner(units);
  for (let i = units.length - 1; i >= 0; i--) {
    const unit = units[i];
    if (!unit || unit.kind === 'day-separator' || unit.kind === 'session-condition' || unit.kind === 'background-tasks') continue;
    // On a live turn skip the unfolded steps and narration below a process-only header.
    if (live && theme().layout.agentConversation) {
      if (unit.kind === 'turn-process') return unit.itemId;
      if (unit.kind !== 'message') continue;
      if ((unit.data as ChatMessage).conversationNarration) continue;
    }
    if (unit.kind === 'message') return messageBackgroundOwner(unit.data as ChatMessage, unit.itemId);
    return null;
  }
  return undefined;
}

function hasHeldInputOnly({ at, pendingPrompt, pendingMessages }: ActiveRows): boolean {
  const pending = [...(pendingPrompt ? [pendingPrompt] : []), ...pendingMessages];
  return !at && pending.length > 0 && pending.every(input => input.stopped || input.delivery?.state === 'waiting'
    || input.delivery?.state === 'failed' || input.delivery?.state === 'unknown');
}

function flattenAfterCommitted(turns: readonly TranscriptTurn[], ctx: SegmentCtx, prevKind: string | undefined, reads: ActiveTierReads): Units {
  return flattenTier(turns, ctx, SEGMENTERS, UNIT_REGISTRY, prevKind, reads.committedBuild()!.dayKey,
    lastConversationMessage(reads.committedUnits()), trailingActivity(reads.committedUnits()), reads.committedUnits().at(-1));
}

function buildActiveRows(reads: ActiveTierReads, input: ActiveRows, withBackground: boolean): Units {
  const { at, pendingPrompt, pendingMessages, condition, prevKind } = input;
  const full = reads.segmentCtx(true);
  const ctx = withBackground ? full : { ...full, backgroundTasks: () => null };
  if (!at && !pendingPrompt && !pendingMessages.length) {
    if (!condition && !withBackground) return [];
    return flattenAfterCommitted([], ctx, prevKind, reads);
  }
  const activeTurn = activeTurnWithInputs(at, pendingPrompt, pendingMessages, reads.state().transcript.state.committedTurns)!;
  // Reserve the process row from send to startup. A held input has no process row but still shows host status.
  const held = hasHeldInputOnly(input);
  const body = flattenAfterCommitted([activeTurn], held ? { ...ctx, active: false } : ctx, prevKind, reads);
  if (!held) return body;
  return [...body, ...flattenTier([], ctx, SEGMENTERS, UNIT_REGISTRY, body.at(-1)?.kind ?? prevKind,
    reads.committedBuild()!.dayKey, lastConversationMessage(body), trailingActivity(body), body.at(-1))];
}

export function buildActiveLayout(reads: ActiveTierReads): { units: Units; backgroundOwner: string | null } {
  const { state, projectedInputs, committedBuild, committedUnits, theme } = reads;
  committedBuild();
  const at = projectedInputs().active;
  const pendingPrompt = state().session.state.pendingPrompt;
  const pendingMessages = projectedInputs().waiting;
  // The current condition is still drawn even without an active turn or a pending prompt.
  const condition = state().session.state.condition;
  const sessions = state().session.state.backgroundTasks;
  const background = sessions.commands.length > 0 || sessions.subagents.length > 0;
  const prevKind = committedUnits().length > 0 ? committedUnits()[committedUnits().length - 1].kind : undefined;
  const input = { at, pendingPrompt, pendingMessages, condition, prevKind };
  const units = buildActiveRows(reads, input, false);
  if (!background) return { units, backgroundOwner: null };

  // A live `null` means the last row cannot own tasks. Only an empty live tier falls back to the committed tier.
  const activeOwner = backgroundOwnerIn(units, theme, true);
  const owner = activeOwner === undefined ? backgroundOwnerIn(committedUnits(), theme) ?? null : activeOwner;
  if (owner) return { units, backgroundOwner: owner };
  return { units: buildActiveRows(reads, input, true), backgroundOwner: BACKGROUND_TASKS_ID };
}

/** Reserve attached background tasks with their owner row. A standalone row carries its own tasks. */
export function measureBackgroundAttachment(owner: string | null, state: () => ChatState,
  viewState: () => ChatState['viewState']): MeasureCtx['background'] {
  if (!owner || owner === BACKGROUND_TASKS_ID) return null;
  const sessions = state().session.state.backgroundTasks;
  const view = backgroundTasksView(sessions, (id) => viewState().isCollapsed(id));
  return { ownerId: owner, commands: view.commands, subagents: view.subagents, expanded: view.expanded };
}
