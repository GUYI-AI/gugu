import { describe, expect, it } from 'vitest';
import { resolveSessionProviderSelection } from '@shared/core/sessions/provider-selection';

const agents = ['gemini', 'codex', 'claude'] as const;
const pick = (installed: string[], installOnCreate: string[]) => resolveSessionProviderSelection({
  defaultProviderId: null, providerOverride: null, knownProviderIds: [...agents],
  installedProviderIds: installed as never, installOnCreateProviderIds: installOnCreate as never, availabilityKnown: true,
});

describe('no agent installed on this computer', () => {
  it('picks the one that installs on send, so the first send goes through', () => {
    expect(pick([], ['codex'])).toEqual({ providerId: 'codex', createDisabled: false, error: null, chosenByUser: false });
  });

  it('keeps an installed agent ahead of installing one', () => {
    expect(pick(['claude'], ['codex']).providerId).toBe('claude');
    expect(pick(['gemini'], ['codex']).providerId).toBe('gemini');
  });

  it('stays unpicked when nothing can be installed here', () => {
    expect(pick([], []).providerId).toBeNull();
  });
});
