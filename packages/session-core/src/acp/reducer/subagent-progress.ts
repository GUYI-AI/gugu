import type { AgentState } from '../models/agents';
import type { ToolNode, TranscriptItem, TranscriptTurn } from '../models/turns';
import type { ParserState } from './reducer';
import { committedSlotsWith } from './entity-owner';

/**
 * Project a native child's current facts onto its original launch row without changing that call's outcome.
 *
 * `previous`: the state this one was reduced from, already projected. A committed turn it already held only needs
 * projecting again when it launched an agent that changed since; without this a replay walks every committed turn on
 * every event.
 */
export function projectSubagentProgress(state: ParserState, previous?: ParserState): ParserState {
  const owners = new Map(state.agents.filter((agent) => agent.subagentSessionId).map((agent) => [agent.toolCallId, agent]));
  if (owners.size === 0) return state;
  const kept = new Set(previous?.agents);
  const relaunched = state.agents.filter((agent) => agent.subagentSessionId && !kept.has(agent)).map((agent) => agent.toolCallId);
  const { committed: current, active } = state.transcript;
  const before = previous?.transcript.committed;
  // Visit new turns and the launches of changed agents, found by slot or call id.
  const committed = before === current && !relaunched.length ? current : projectDueTurns(current, before, relaunched, owners) ?? current;
  const live = active ? turn(active, owners) : null;
  return committed === current && live === active ? state : { ...state, transcript: { committed, active: live } };
}

function nodes<T extends TranscriptItem | ToolNode>(items: T[], owners: Map<string, AgentState>): T[] {
  let changed = false;
  const next: T[] = [];
  for (const item of items) {
    let result: T = item;
    if (item.kind === 'spawn-subagent-tool-call') {
      const agent = owners.get(item.toolCallId);
      if (agent && differs(item, agent)) result = { ...item, agentStatus: agent.status, canCancel: agent.canCancel === true,
        agentStartedAt: agent.startedAt,
        // Live text stays in the registry to avoid rewriting the stored launch turn on every chunk.
        ...(agent.status === 'running' ? {} : { outputText: agent.output, reasoningText: agent.reasoning }),
        ...(agent.model ? { model: agent.model } : {}),
      };
    }
    if ('children' in result && result.children?.length) {
      const children = nodes(result.children, owners);
      if (children !== result.children) result = { ...result, children };
    }
    changed ||= result !== item;
    next.push(result);
  }
  return changed ? next : items;
}

function turn(value: TranscriptTurn, owners: Map<string, AgentState>): TranscriptTurn {
  const items = nodes(value.items, owners);
  return items === value.items ? value : { ...value, items };
}

function projectDueTurns(current: TranscriptTurn[], before: TranscriptTurn[] | undefined, relaunched: string[], owners: Map<string, AgentState>): TranscriptTurn[] | null {
  const due = new Set<number>();
  for (let index = 0; index < current.length; index++) if (before?.[index] !== current[index]) due.add(index);
  for (const id of relaunched) for (const index of committedSlotsWith(current, id)) due.add(index);
  let next: TranscriptTurn[] | null = null;
  for (const index of due) {
    const projected = turn(current[index], owners);
    if (projected !== current[index]) (next ??= [...current])[index] = projected;
  }
  return next;
}

function differs(item: Extract<ToolNode, { kind: 'spawn-subagent-tool-call' }>, agent: AgentState): boolean {
  return item.agentStatus !== agent.status || item.canCancel !== (agent.canCancel === true) || item.agentStartedAt !== agent.startedAt ||
    (agent.status !== 'running' && (item.outputText !== agent.output || item.reasoningText !== agent.reasoning)) ||
    (agent.model !== undefined && item.model !== agent.model);
}
