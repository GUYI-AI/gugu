import { expect, it } from 'vitest';
import { harnessCatalogToOptions } from './harness-model-field';

it('keeps a Codex sign-in Gugu cannot read in the menu, greyed, with its store and the way out', () => {
  const options = harnessCatalogToOptions({
    kind: 'ready', models: [], selected: null, efforts: [], selectedEffort: null,
    subscriptionGroups: [{ connectionId: 'native', name: 'Codex', current: true, plan: 'ChatGPT', models: [], signInStore: 'keyring' }],
  }, undefined, 'codex');
  expect(options).toEqual({
    'subscription:native:unreadable-sign-in': expect.objectContaining({
      groupLabel: 'Codex', tag: 'ChatGPT', subscriptionAccountId: 'native', disabled: true,
      name: expect.any(String),
      disabledReason: expect.stringMatching(/"?keyring"?[\s\S]*cli_auth_credentials_store/),
    }),
  });
});
