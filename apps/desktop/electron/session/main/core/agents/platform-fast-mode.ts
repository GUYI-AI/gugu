import type { CreationFastGroup } from '@shared/core/agents/create-fast-mode';
import { log } from '@main/lib/logger';
import { runCodexModelRead } from '../../../../foundation/codex-model-process';

/** Platform GPT models use the installed Codex model metadata, without a vendor login probe. */
export async function platformCreationFastGroup(provider: string, model: string,
  read: () => Promise<string> = readCodexModelMetadata): Promise<CreationFastGroup | null> {
  if (provider !== 'codex' || !model.startsWith('platform:')) return null;
  try {
    const payload: unknown = JSON.parse(await read());
    const rows = payload && typeof payload === 'object' && 'models' in payload ? payload.models : null;
    if (!Array.isArray(rows)) throw new Error('Codex bundled catalog did not contain models');
    const selected: { slug?: unknown; service_tiers?: unknown } | null | undefined = rows.find((row: { slug?: unknown } | null) => row?.slug === model.slice('platform:'.length));
    const tiers: unknown = selected?.service_tiers;
    if (!Array.isArray(tiers) || !tiers.some((tier: { id?: unknown } | null) => tier?.id === 'priority' || tier?.id === 'fast')) return null;
    return { model, selected: 'off', available: [{ id: 'off', name: 'Off' }, { id: 'on', name: 'On' }] };
  } catch (error) {
    log.warn('[platform-fast-mode] native model metadata unavailable', { provider, model, error: String(error) });
    return null;
  }
}

/** This computer's codex, asked for its own model table. */
export function readCodexModelMetadata(timeoutMs = 10_000): Promise<string> {
  return runCodexModelRead(async () => {
    const { resolveLocalAcpSpawnContext } = await import('../acp/transport/local-acp-process-host');
    return resolveLocalAcpSpawnContext('codex');
  }, timeoutMs);
}
