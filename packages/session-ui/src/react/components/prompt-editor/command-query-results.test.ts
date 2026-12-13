import { describe, expect, it } from 'vitest';
import { commandQueryItems, currentCommandEmptyLabel } from './command-query-results';
import type { CommandQuery } from './types';

describe('slash query empty result ownership', () => {
  const empty = { items: [], emptyLabel: 'No matching commands' };
  const command = { id: 'review', name: 'review', token: '/review', behavior: 'insert' as const };

  it('does not show the previous response while a new response waits or after it returns a real item', async () => {
    let settle: (value: Awaited<ReturnType<CommandQuery>>) => void = () => {};
    const wait = new Promise<Awaited<ReturnType<CommandQuery>>>(resolve => { settle = resolve; });
    const old: CommandQuery = async () => empty;
    const current: CommandQuery = () => wait;
    const [oldRow] = await commandQueryItems(old, 'rev', 1);
    const pending = commandQueryItems(current, 'rev', 2);
    expect(currentCommandEmptyLabel(oldRow, current, 'rev', 2)).toBeUndefined();
    expect(currentCommandEmptyLabel(oldRow, old, 'rev', 2)).toBeUndefined();
    settle([command]);
    expect(await pending).toEqual([command]);
  });

  it('shows only a genuine empty answer for the matching query and revision, not missing or provisional data', async () => {
    const source: CommandQuery = async () => empty;
    const [result] = await commandQueryItems(source, 'no-answer', 1);
    expect(currentCommandEmptyLabel(result, source, 'no-answer', 1)).toBe(empty.emptyLabel);
    expect(currentCommandEmptyLabel(result, source, 'another', 1)).toBeUndefined();
    expect(currentCommandEmptyLabel(undefined, source, 'no-answer', 1)).toBeUndefined();
    expect(await commandQueryItems(async () => [], 'no-answer', 1)).toEqual([]);
    expect(await commandQueryItems(async () => ({ items: [command], emptyLabel: empty.emptyLabel }), 'rev', 1)).toEqual([command]);
  });
});
