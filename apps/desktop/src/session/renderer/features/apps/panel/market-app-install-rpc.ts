import type { InstallConsentAsk } from '../install-consent';
import type { AppsApi } from '../apps-host';

type InstallApi = Pick<AppsApi, 'installFromMarket'>;

/** A ref without a version takes the one the market offers. */
export async function prepareMarketInstall(api: InstallApi, ref: Parameters<InstallApi['installFromMarket']>[0]['ref']) {
  const result = await api.installFromMarket({ ref, consent: { kind: 'return' } });
  if (!result.success || !result.data) throw new Error(result.error);
  if (result.data.outcome !== 'ask') throw new Error('Market install preparation did not return a package');
  return result.data;
}

export async function commitMarketInstall(api: InstallApi, ask: InstallConsentAsk) {
  const result = await api.installFromMarket({
    ref: { extensionId: ask.manifest.id, version: ask.manifest.version },
    consent: { kind: 'given', digest: ask.manifestDigest },
  });
  return {
    success: !!result.success && result.data?.outcome === 'confirmed',
    error: result.error,
  };
}
