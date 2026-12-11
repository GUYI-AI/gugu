import type { TranscriptMessage, TranscriptTurn } from '../acp/client';

type Item = TranscriptTurn['items'][number];

function itemClock(item: Item): number | undefined {
  return 'at' in item && typeof item.at === 'number' ? item.at : 'startedAt' in item && typeof item.startedAt === 'number' ? item.startedAt : undefined;
}

function withNotifications(turn: TranscriptTurn, extra: readonly TranscriptMessage[]): TranscriptTurn {
  const existing = new Set(turn.items.flatMap(item => item.kind === 'message' && item.ownerNotification ? [item.ownerNotification.requestId] : []));
  // Neither an undated item nor one with an invalid clock can be the first later item.
  const clocks = turn.items.map(itemClock);
  let latest = clocks.reduce<number>((max, clock) => clock !== undefined && clock > max ? clock : max, -Infinity);
  const additions: { item: TranscriptMessage; clock: number }[] = [];
  for (const item of extra) {
    if (existing.has(item.ownerNotification!.requestId)) continue;
    const clock = itemClock(item);
    // An undated notification was appended: put it after everything available at its arrival, even
    // if a later notification sorts earlier. Stable ties keep the original arrival order.
    const position = clock === undefined || Number.isNaN(clock) ? latest : clock;
    latest = Math.max(latest, position);
    additions.push({ item, clock: position });
  }
  additions.sort((a, b) => a.clock - b.clock);
  const items: Item[] = [];
  let next = 0;
  // Preserve the provider's own order, even when its clock moves backwards or a tool has no clock.
  for (let i = 0; i < turn.items.length; i++) {
    while (next < additions.length && additions[next]!.clock < (clocks[i] ?? -Infinity)) items.push(additions[next++]!.item);
    items.push(turn.items[i]!);
  }
  while (next < additions.length) items.push(additions[next++]!.item);
  return { ...turn, items: items.map((item, seq) => ({ ...item, seq })) };
}

function notificationTargets(turns: readonly TranscriptTurn[], activeTurn: TranscriptTurn | null, origins: ReadonlyMap<string, string>) {
  const targets = new Map<string, { first: TranscriptTurn; next?: TranscriptTurn }>();
  function remember(id: string, turn: TranscriptTurn) {
    const target = targets.get(id);
    if (!target) targets.set(id, { first: turn });
    else if (target.first !== turn) target.next ??= turn;
  }
  function add(turn: TranscriptTurn) {
    const id = turn.id, origin = origins.get(id);
    remember(id, turn);
    if (origin !== undefined) remember(origin, turn);
  }
  for (const turn of turns) add(turn);
  if (activeTurn) add(activeTurn);
  return targets;
}

/** Project durable host messages into the turn that actually made the call without revising provider history. */
export function projectOwnerNotifications(turns: readonly TranscriptTurn[], activeTurn: TranscriptTurn | null, origins: ReadonlyMap<string, string> = new Map()): { turns: TranscriptTurn[]; activeTurn: TranscriptTurn | null } {
  const additions = new Map<string, TranscriptMessage[]>();
  const detached = new Set<string>();
  let targets: ReturnType<typeof notificationTargets> | undefined;
  for (const turn of turns) {
    if (!turn.items.length || !turn.items.every(item => item.kind === 'message' && item.ownerNotification)) continue;
    for (const item of turn.items) {
      if (item.kind !== 'message' || !item.ownerNotification?.sourceTurnId) continue;
      targets ??= notificationTargets(turns, activeTurn, origins);
      const choice = targets.get(item.ownerNotification.sourceTurnId);
      const target = choice?.first === turn ? choice.next : choice?.first;
      if (!target) continue;
      detached.add(turn.id);
      const id = target.id;
      const extra = additions.get(id);
      if (extra) extra.push(item);
      else additions.set(id, [item]);
    }
  }
  const attach = (turn: TranscriptTurn): TranscriptTurn => {
    const extra = additions.get(turn.id);
    return extra ? withNotifications(turn, extra) : turn;
  };
  return { turns: turns.filter(turn => !detached.has(turn.id)).map(attach), activeTurn: activeTurn ? attach(activeTurn) : null };
}
