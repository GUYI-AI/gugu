import { expect, it } from 'vitest';
import {
  CONTEXT_THRESHOLD_ENV,
  CONTEXT_WINDOW_ENV,
  CONTEXT_WINDOW_OVERRIDE_ENV,
  contextCompactionSettings,
  contextThresholdForWindow,
  contextTierChoice,
  contextWindowOverride,
  supportsContextWindow,
  supportsContextThreshold,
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

it('separates window and threshold support across model routes', () => {
  expect(supportsContextThreshold('kilocode')).toBe(true);
  expect(supportsContextWindow('kilocode', 'platform:glm')).toBe(true);
  expect(supportsContextWindow('kilocode', 'kilo/glm')).toBe(false);
  expect(supportsContextWindow('codex', 'gpt-5.5')).toBe(true);
  for (const harness of ['zcode', 'kiro', 'copilot']) {
    expect(supportsContextThreshold(harness)).toBe(false);
    expect(supportsContextWindow(harness, 'platform:glm')).toBe(false);
    expect(supportsContextWindow(harness, 'native-model')).toBe(false);
  }
});

it('distinguishes the saved threshold bound from an explicit window override', () => {
  expect(contextWindowOverride({ [CONTEXT_WINDOW_ENV]: '300000' })).toBeUndefined();
  expect(contextWindowOverride({ [CONTEXT_WINDOW_OVERRIDE_ENV]: '300000' }, 200_000)).toBe(200_000);
  expect(contextWindowOverride({ [CONTEXT_WINDOW_OVERRIDE_ENV]: '300000' })).toBe(300_000);
});
