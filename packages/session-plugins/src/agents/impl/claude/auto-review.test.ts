import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import { expect, it } from 'vitest';
import { claudeReviewConfig } from './auto-review';

const modes = {
  id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default',
  options: [{ value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }],
} satisfies SessionConfigOption;
const model = (currentValue: string) => ({
  id: 'model', name: 'Model', category: 'model', type: 'select', currentValue,
  options: [{ value: 'haiku', name: 'Claude Haiku 5.5' }],
}) satisfies SessionConfigOption;

it('resolves the native alias from the producer model choice, with the CLI version still required', () => {
  const options = [model('haiku'), modes];
  expect(claudeReviewConfig(options, '2.1.302')).toEqual(options);
  expect(claudeReviewConfig(options, '2.1.301')).toEqual([options[0], { ...modes, options: [modes.options[0]] }]);
});

it('keeps a gateway model refused by the CLI visible with its reason and no reviewer', () => {
  expect(claudeReviewConfig([model('claude-sonnet-4-5'), modes], '2.1.302', {
    allowed: true, byHaiku: true, reviewer: { kind: 'connection', label: 'My reviewer' },
  })[1]).toEqual({ ...modes, options: [
    modes.options[0],
    { ...modes.options[1], _meta: {
      'gugu:auto-review-disabled': true, 'gugu:auto-review-haiku': false,
      'gugu:auto-review-reason': 'taskConfig.reviewMainModelUnsupported',
    } },
  ] });
  const reviewer = { kind: 'platform', label: 'Haiku' } as const;
  expect(claudeReviewConfig([model('claude-sonnet-5-5'), modes], '2.1.302', {
    allowed: true, byHaiku: true, reviewer,
  })[1]).toMatchObject({ options: [modes.options[0], { value: 'auto', _meta: {
    'gugu:auto-review-disabled': false, 'gugu:auto-review-haiku': true, 'gugu:auto-reviewer': reviewer,
  } }] });
});
