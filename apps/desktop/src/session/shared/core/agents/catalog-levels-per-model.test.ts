import { describe, expect, it } from 'vitest';
import type { HarnessCatalogState } from '@main/core/agents/harness-model-catalog';
import { harnessCatalogToModelsCapability, resolveCreateEfforts } from './create-efforts';

// The probe reads thought_level on the model its session is on (`selected`); agy 1.5.25 re-reports it per model
// (Hydrogen low…xhigh, Carbon none). Those levels are Hydrogen's, never Carbon's.
const levels = [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }];
const catalog: HarnessCatalogState = {
  kind: 'ready',
  models: [{ id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }, { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }],
  selected: 'gemini-4-hydrogen',
  efforts: levels,
  selectedEffort: 'high',
};
const efforts = (model: string | null, state: HarnessCatalogState = catalog) => resolveCreateEfforts({
  state, effortCapability: undefined, staticModelsCapability: undefined, model, platformModel: null, leg: 'acp',
} as Parameters<typeof resolveCreateEfforts>[0]);

describe('catalog thinking levels belong to the model they were read on', () => {
  it('offers them for that model and for no model named', () => {
    expect(Object.keys(efforts('gemini-4-hydrogen')?.options ?? {})).toEqual(['low', 'high']);
    expect(efforts('gemini-4-hydrogen')?.defaultId).toBe('high');
    expect(Object.keys(efforts(null)?.options ?? {})).toEqual(['low', 'high']);
  });

  it('offers none for another model the harness did not read levels for', () => {
    expect(efforts('gemini-4-carbon')).toBeNull();
  });

  it("uses the other model's own read when one is given", () => {
    const carbonRead: HarnessCatalogState = { ...catalog, selected: 'gemini-4-carbon', efforts: [], selectedEffort: null };
    expect(efforts('gemini-4-carbon', carbonRead)).toBeNull();
    const neonRead: HarnessCatalogState = { ...catalog, selected: 'gemini-4-neon', efforts: [{ id: 'medium', name: 'Medium' }], selectedEffort: 'medium' };
    expect(Object.keys(efforts('gemini-4-neon', neonRead)?.options ?? {})).toEqual(['medium']);
  });

  it('puts them on the selected model only in the models capability', () => {
    const capability = harnessCatalogToModelsCapability(catalog, ['low', 'high']);
    expect(capability?.modelOptions['gemini-4-hydrogen']).toMatchObject({ effortIds: ['low', 'high'], defaultEffortId: 'high' });
    expect(capability?.modelOptions['gemini-4-carbon']).toEqual({ name: 'Gemini 4 Carbon' });
  });
});
