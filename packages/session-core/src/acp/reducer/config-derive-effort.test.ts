import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { deriveConfigGroups, withDeclaredCategories } from './config-derive';

const depth = (category: string, id = 'thinking_level') => ({
  id, name: 'Thinking level', category, type: 'select', currentValue: 'high',
  options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
}) as unknown as SessionConfigOption;

describe('the depth option, however a provider files it', () => {
  it('is the effort axis under thought_level, thinking_level, or a declared id in another category', () => {
    for (const option of [depth('thought_level'), depth('thinking_level')]) {
      expect(deriveConfigGroups(withDeclaredCategories([option], undefined)).efforts).toMatchObject({ configId: 'thinking_level', selected: 'high' });
    }
    const declared = withDeclaredCategories([depth('model_config')], { effort: { configId: 'thinking_level' } });
    expect(deriveConfigGroups(declared).efforts).toMatchObject({ configId: 'thinking_level', available: [{ id: 'low' }, { id: 'high' }] });
  });

  it('leaves other model_config options alone (Fast stays Fast)', () => {
    const fast = { id: 'fast', name: 'Fast', category: 'model_config', type: 'select', currentValue: 'off',
      options: [{ value: 'on', name: 'On' }, { value: 'off', name: 'Off' }] } as unknown as SessionConfigOption;
    const groups = deriveConfigGroups(withDeclaredCategories([fast], { effort: { configId: 'thinking_level' } }));
    expect(groups.efforts).toBeNull();
    expect(groups.fastMode).toMatchObject({ configId: 'fast' });
  });
});

it('keeps Fast capability on its exact model instead of inheriting the selected model’s setting', () => {
  const slot = { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'selected',
    options: [
      { value: 'selected', name: 'Selected' },
      { value: 'target', name: 'Target', _meta: { 'gugu:fast-supported': true } },
      { value: 'other', name: 'Other', _meta: { 'gugu:fast-supported': false } },
    ],
  } as SessionConfigOption;
  const { modelOptions, fastMode } = deriveConfigGroups([slot]);
  expect(fastMode).toBeNull();
  expect(modelOptions?.available).toEqual([
    { id: 'selected', name: 'Selected' },
    { id: 'target', name: 'Target', features: { fastSupported: true } },
    { id: 'other', name: 'Other' },
  ]);
});
