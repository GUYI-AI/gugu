import { describe, expect, it } from 'vitest';
import { ticksFromTurns, type TimelineTurn } from './session-timeline-turns';

const turn = (seq: number, reference?: string): TimelineTurn =>
  ({ id: `t${seq}`, anchorItemId: `i${seq}`, itemIds: [`i${seq}`], prompt: '', reply: '', seq, ...(reference ? { reference } : {}) });
const ranges = (ticks: ReturnType<typeof ticksFromTurns>) => ticks.map(({ from, to }) => [from, to]);

describe('timeline tick numbers', () => {
  it('counts a whole conversation from its first turn, as before paging', () => {
    expect(ranges(ticksFromTurns([turn(0), turn(1), turn(2)], 2))).toEqual([[1, 2], [3, 3]]);
  });

  it('numbers a page of a long conversation from the start of the conversation, not from the page', () => {
    // An older page (18,370–18,373) above the loaded end (18,396–18,397), with a hidden turn (18,372) between page rows.
    const page = [turn(18_369, 'r1'), turn(18_370, 'r2'), turn(18_372, 'r3')];
    const loaded = [turn(18_395), turn(18_396)];
    expect(ranges(ticksFromTurns([...page, ...loaded], 2, true))).toEqual([[18_370, 18_371], [18_373, 18_373], [18_396, 18_397]]);
  });

  it('never lets one tick span the page and the loaded turns below it', () => {
    const ticks = ticksFromTurns([turn(10, 'r'), turn(500), turn(501)], 2, true);
    expect(ranges(ticks)).toEqual([[11, 11], [501, 502]]);
  });
});
