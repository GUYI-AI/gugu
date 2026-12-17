import { expect, it } from 'vitest';
import { sessionTitleRequestBody } from './session-title-namer';

// The issued spec of glm-5.3-flash on production (reasoning_efforts, low to high). Since 2026-12-16 its upstream
// rejects `thinking: {type: disabled}` with 400 and only accepts these levels.
it('asks for the lowest level the issued model accepts, never a vendor-specific thinking switch', () => {
  const body = sessionTitleRequestBody('glm-5.3-flash', ['low', 'high', 'max'], 'Why does the upload keep retrying after a timeout?');
  expect(body.reasoning_effort).toBe('low');
  expect(body).not.toHaveProperty('thinking');
});

it('sends no reasoning parameter when the model has no reasoning levels', () => {
  const body = sessionTitleRequestBody('deepseek-v4-flash', [], 'Why does the upload keep retrying after a timeout?');
  expect(body).not.toHaveProperty('reasoning_effort');
  expect(body).not.toHaveProperty('thinking');
});
