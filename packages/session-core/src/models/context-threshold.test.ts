import { expect, it } from 'vitest';
import {
  CONTEXT_THRESHOLD_ENV,
  CONTEXT_WINDOW_ENV,
  contextCompactionSettings,
  contextThresholdForWindow,
  contextTierChoice,
  defaultAutoCompactTokens,
} from './context-threshold';

it('lowers a saved auto-compaction threshold strictly below a smaller window', () => {
  const previous = { tokens: 420_000, maximum: 600_000 };
  const next = contextThresholdForWindow(previous, 300_000);

  expect(next).toEqual({ tokens: 299_999, maximum: 300_000 });
  expect(contextCompactionSettings({
    [CONTEXT_THRESHOLD_ENV]: String(next.tokens),
    [CONTEXT_WINDOW_ENV]: String(next.maximum),
  }, 1_000_000)).toEqual({ tokens: 299_999, reserve: 700_001 });
});

// owner 11-27 02:38 / 02:35: 300K / 600K / 900K that fit, plus the maximum itself; 300K by default, the maximum when smaller.
it('offers the tiers under a max context plus the max, defaulting to 300K', () => {
  expect(contextTierChoice(1_000_000)).toEqual({ contextLengths: [300_000, 600_000, 900_000, 1_000_000], defaultContextLength: 300_000 });
  expect(contextTierChoice(600_000)).toEqual({ contextLengths: [300_000, 600_000], defaultContextLength: 300_000 });
  expect(contextTierChoice(400_000)).toEqual({ contextLengths: [300_000, 400_000], defaultContextLength: 300_000 });
  expect(contextTierChoice(200_000)).toEqual({ contextLengths: [200_000], defaultContextLength: 200_000 });
});

// Each harness's own default compaction point, from its docs (sources on `defaultAutoCompactTokens`).
it('shows where each harness compacts by itself', () => {
  // Claude: at the window, except near 400K for a model it knows with a native 1M window; a gateway ID compacts at the window it is told.
  expect(defaultAutoCompactTokens('claude', 'opus[1m]', 1_000_000)).toBe(400_000);
  expect(defaultAutoCompactTokens('claude', 'sonnet', 200_000)).toBe(200_000);
  expect(defaultAutoCompactTokens('claude', 'platform:claude-opus-5-5', 1_000_000)).toBe(1_000_000);
  expect(defaultAutoCompactTokens('claude', 'custom:00000000-0000-0000-0000-000000000000:glm-5.3', 600_000)).toBe(600_000);
  expect(defaultAutoCompactTokens('claude', 'custom:00000000-0000-0000-0000-000000000000:claude-sonnet-5-5', 1_000_000)).toBe(400_000);
  // OpenCode keeps 15% free, at least 16K; Pi keeps 16384.
  expect(defaultAutoCompactTokens('opencode', 'x', 1_000_000)).toBe(850_000);
  expect(defaultAutoCompactTokens('opencode', 'x', 100_000)).toBe(84_000);
  expect(defaultAutoCompactTokens('pi', 'x', 300_000)).toBe(283_616);
  // Codex reports its own.
  expect(defaultAutoCompactTokens('codex', 'x', 300_000)).toBeUndefined();
});
