/**
 * @@@row-presence - the one place that says whether a row is coming, going or folded.
 *
 * Projection says what belongs on screen now. A row it dropped stays listed here, as the object it was, until its height
 * reaches nothing; a row it added starts from nothing. Both run on the height tween a fold click uses, so the
 * virtualizer stays the only thing that positions a row, whether a click or an event made the change. A leaving row is
 * the row itself, ❌ a picture of it.
 */
import type { RenderUnit } from '@session-chat/core/units';
import type { Virtualizer } from '@session-chat/core/virtualizer';
import type { ActivityLane } from '@session-chat/state/activity-lanes';
import type { UnitsView } from '@session-chat/state/flatten';
import type { TweenRegistry } from './tween-registry';

export type Tiers = { committed: RenderUnit[]; active: RenderUnit[] };
/** `entering` gives the height each new row starts from; `leaving` ids are listed only until they reach no height. */
export type Presented = Tiers & { entering: Map<string, number>; leaving: ReadonlySet<string> };

const shape = (unit: RenderUnit): string => `${unit.kind}/${(unit.data as { conversationPart?: string }).conversationPart ?? ''}`;
/** What the reader typed is there at once, and is replaced at once by its echo. */
const own = (unit: RenderUnit): boolean => unit.kind === 'message' && (unit.data as { role?: string }).role === 'user';

const NONE: ReadonlySet<string> = new Set();

/** Which rows of `now` grow in, from what height, and which dropped rows they are the same rows as. */
function arrivals(old: RenderUnit[], now: RenderUnit[], boundary: string | undefined, drawn: (id: string) => number | undefined) {
  const ids = new Set(now.map(unit => unit.id));
  const known = new Set(old.map(unit => unit.id));
  // A row dropped where a row of its shape arrived is that row under a new key (a process line moving on, an echo taking
  // over): it neither leaves nor grows from nothing, and the new one starts from the height the old one had.
  const dropped = new Map<string, RenderUnit[]>();
  let after = boundary;
  for (const unit of old) {
    if (ids.has(unit.id)) { after = unit.id; continue; }
    const place = `${after} ${shape(unit)}`;
    dropped.set(place, [...dropped.get(place) ?? [], unit]);
  }

  // A new row grows in under a row on screen; one above all of those is an older page.
  const entering = new Map<string, number>();
  const replaced = new Set<RenderUnit>();
  let under = boundary !== undefined && drawn(boundary) !== undefined;
  after = boundary;
  for (const unit of now) {
    if (known.has(unit.id)) {
      after = unit.id;
      under ||= drawn(unit.id) !== undefined;
      continue;
    }
    const was = dropped.get(`${after} ${shape(unit)}`)?.shift();
    if (was) replaced.add(was);
    const from = was ? drawn(was.id) : 0;
    if (under && !own(unit) && from !== undefined) entering.set(unit.id, from);
  }
  return { entering, replaced };
}

/** The dropped rows still on screen, under the row each one followed. */
function departures(old: RenderUnit[], ids: ReadonlySet<string>, boundary: string | undefined, replaced: ReadonlySet<RenderUnit>,
  drawn: (id: string) => number | undefined) {
  const kept = new Map<string | undefined, RenderUnit[]>();
  const leaving = new Set<string>();
  let previous = boundary;
  for (const unit of old) {
    if (ids.has(unit.id)) { previous = unit.id; continue; }
    if (own(unit) || replaced.has(unit) || drawn(unit.id) === undefined) continue;
    leaving.add(unit.id);
    let rows = kept.get(previous);
    if (!rows) kept.set(previous, rows = []);
    rows.push(unit.leaving ? unit : { ...unit, leaving: true });
  }
  return { kept, leaving };
}

/** `drawn` is the height a row has on screen, undefined for one that is not there. */
export function presentTiers(before: Presented | undefined, next: Tiers, drawn: (id: string) => number | undefined): Presented {
  const settled = { ...next, entering: new Map<string, number>(), leaving: NONE };
  if (!before) return settled;
  // A streamed change leaves the committed tier alone, and then only the running turn is compared.
  const same = before.committed === next.committed;
  if (same && before.active === next.active && !before.leaving.size) return before;
  const old = same ? before.active : [...before.committed, ...before.active];
  const now = same ? next.active : [...next.committed, ...next.active];
  const ids = new Set(now.map(unit => unit.id));
  const boundary = same ? next.committed.at(-1)?.id : undefined;
  const { entering, replaced } = arrivals(old, now, boundary, drawn);

  const { kept, leaving } = departures(old, ids, boundary, replaced, drawn);
  if (!leaving.size) return { ...next, entering, leaving };
  const merge = (tier: RenderUnit[], lead: RenderUnit[]) => [...lead, ...tier.flatMap(unit => [unit, ...(kept.get(unit.id) ?? [])])];
  const atBoundary = same ? kept.get(boundary) ?? [] : [];
  // A row with nothing left above it has nowhere to close from; it belonged to a page that was trimmed.
  return {
    committed: next.committed.some(unit => kept.has(unit.id)) && !same ? merge(next.committed, []) : next.committed,
    active: merge(next.active, atBoundary),
    entering,
    leaving,
  };
}

/** Rows without a mounted component take the same tween: the component that mounts later takes it over. */
export function createRowPresence(virt: Virtualizer, registry: TweenRegistry, changed: (index: number, delta: number) => void,
  indexOf: (id: string) => number) {
  let model: object | undefined;
  let gates = new Map<string, boolean>();
  const heights = new Map<string, number>();
  const owned = new Set<string>();
  const owner = {};
  const clear = () => { for (const id of owned) registry.unregister(id, owner); owned.clear(); heights.clear(); gates.clear(); };
  const tween = (id: string, from: number, to: number) => {
    const at = () => indexOf(id);
    if (registry.heightOf(id) === undefined) registry.set(id, at, from, false, owner);
    registry.set(id, at, to, true);
    owned.add(id);
  };
  return {
    /** A virtualized row hands its in-flight tween back instead of abandoning a partial height. */
    release(unit: RenderUnit, target: number): boolean {
      if (indexOf(unit.id) < 0) return false;
      if (target > 0) heights.set(unit.id, target);
      tween(unit.id, target, target);
      return true;
    },
    sync(current: object, units: UnitsView, lanes: readonly ActivityLane[], expanded: (id: string) => boolean,
      estimate: (unit: RenderUnit) => number) {
      if (current !== model) { clear(); model = current; }
      const next = new Map(lanes.map(lane => [lane.id, expanded(lane.id)]));
      // A new row with no component yet (out of view) opens all the same; a mounted one has taken its arrival already.
      for (const id of registry.arrivals.keys()) {
        const unit = units.at(indexOf(id));
        if (!unit) { registry.unregister(id); continue; }
        const folded = unit.activityFold && !unit.activityPinned && !next.get(unit.activityFold);
        registry.set(id, () => indexOf(id), folded ? 0 : estimate(unit), false, owner);
        owned.add(id);
      }
      for (const lane of lanes) {
        const open = next.get(lane.id)!;
        if (gates.get(lane.id) === open) continue;
        const animate = gates.has(lane.id);
        for (let index = lane.index + 1; index < lane.end; index++) {
          const unit = units.at(index)!;
          if (unit.activityPinned || unit.leaving) continue;
          const before = virt.size(index);
          if (!open && before > 0) heights.set(unit.id, before);
          const target = open ? heights.get(unit.id) ?? estimate(unit) : 0;
          if (animate) tween(unit.id, before, target);
          else {
            const delta = virt.setSize(index, target);
            if (delta) changed(index, delta);
          }
        }
      }
      gates = next;
    },
    dispose() { clear(); },
  };
}
