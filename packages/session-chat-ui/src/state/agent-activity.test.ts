import { expect, it } from 'vitest';
import type { RenderUnit } from '../core/units';
import { foldActivityUnits, retainedActivityRows } from './agent-activity';

function row(id: string, active = true): RenderUnit {
  return {
    kind: 'message', id, itemId: id, groupId: id, groupRole: 'solo', gapBefore: 0, data: {},
    ...(active ? { activityEvent: { id, direction: 'received' as const, actors: [], count: 1, live: false } } : {}),
  };
}

it('keeps a fold across a prepend but gives its original event the key when the group splits', () => {
  const before = foldActivityUnits([row('a')]);
  const together = retainedActivityRows(before, foldActivityUnits([row('z'), row('a')]));
  expect(together[0].id).toBe(before[0].id);
  const split = () => foldActivityUnits([row('z'), row('gap', false), row('a')]);
  const rows = retainedActivityRows(together, split());
  expect(rows.map(unit => unit.id)).toEqual(['agent-activity:z', 'z', 'gap', 'agent-activity:a', 'a']);
  expect(rows[1].activityFold).toBe(rows[0].id);
  expect(rows[4].activityFold).toBe(rows[3].id);
  expect(retainedActivityRows(rows, split()).map(unit => unit.id)).toEqual(rows.map(unit => unit.id));
});
