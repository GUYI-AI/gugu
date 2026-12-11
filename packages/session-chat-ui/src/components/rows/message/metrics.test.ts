import { describe, expect, it } from 'vitest';
import type { ChatLayout } from '@session-chat/core/layout/preset';
import { conversationGaps } from '@session-chat/core/spacing';
import { effectiveMessageVars, userAvailableWidth } from './metrics';

const DOUBLE: ChatLayout = { preset: 'double', userGutter: 72 };

describe('userAvailableWidth', () => {
  it('reserves the whole gutter in a normal column', () => {
    expect(userAvailableWidth(640, DOUBLE)).toBe(568);
  });

  it('keeps ≥3/4 of a narrow column for the pill (#7052: a session squeezed into one of several blocks)', () => {
    expect(userAvailableWidth(128, DOUBLE)).toBe(96);
  });

  it('reserves nothing outside the double-column layout', () => {
    expect(userAvailableWidth(128, { preset: 'single', userGutter: 0 })).toBe(128);
  });
});

const BASE_VARS = { cardBorder: 1, collapsedMaxH: 160, expandedMaxH: 800, userCardPadX: 16, userCardPadY: 12, attachGap: 8, footerH: 24 };
it.each([false, true])('keeps the current dev geometry in standard density (phone=%s)', phone => {
  const layout = { ...DOUBLE, phone };
  expect(effectiveMessageVars(BASE_VARS, { ...layout, messageDensity: 0 })).toEqual(effectiveMessageVars(BASE_VARS, layout));
  expect(conversationGaps(phone, 0)).toEqual(conversationGaps(phone));
});
it.each([-1, 0, 1])('keeps phone utterance gaps and bubble padding non-negative at density %s', messageDensity => {
  const vars = effectiveMessageVars(BASE_VARS, { ...DOUBLE, phone: true, messageDensity });
  expect(vars.userCardPadX).toBe(12 + 4 * messageDensity);
  expect(vars.userCardPadY).toBe(4 + 4 * messageDensity);
  expect(conversationGaps(true, messageDensity).utterance).toBeGreaterThanOrEqual(0);
});
