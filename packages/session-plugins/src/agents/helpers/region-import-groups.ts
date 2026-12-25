import { CN_BUILD } from '@gugu/core/shared/region';
import type { AgentHomeImportGroup } from '@gugu/session-core/agents/plugins';

/** China build: the person's settings name their own models, keys and endpoints; the rest is still copied in. */
export function regionImportGroups(groups: readonly AgentHomeImportGroup[]): readonly AgentHomeImportGroup[] {
  return CN_BUILD ? groups.filter((group) => group.id !== 'settings') : groups;
}
