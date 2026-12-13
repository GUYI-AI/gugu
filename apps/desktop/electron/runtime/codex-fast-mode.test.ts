import { describe, expect, it } from 'vitest';
import { codexTierForTurn } from './codex-fast-mode.mjs';

describe('the service tier of a Codex turn', () => {
  const model = { serviceTiers: [{ id: 'priority', name: 'Fast' }] };

  it.each([
    ['keeps the tier the person configured', model, false, 'flex', 'flex'],
    ['keeps it on a model that lists no tiers', {}, false, 'flex', 'flex'],
    ['runs Fast when the switch is on', model, true, 'flex', 'priority'],
    ['stays standard with the switch off, whatever the config says about Fast', model, false, 'priority', 'default'],
    ['reads the older config name of Fast the same way', model, false, 'fast', 'default'],
    ['is standard when Codex names no tier', model, false, null, 'default'],
    ['is standard when Codex does not report one', model, false, undefined, 'default'],
  ] as const)('%s', (_name, current, fast, opened, tier) => {
    expect(codexTierForTurn(current, fast, opened)).toBe(tier);
  });
});
