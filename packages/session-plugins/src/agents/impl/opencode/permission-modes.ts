import type { ProviderPermissionModeMap } from '@gugu/session-core/acp/models/permissions';

/** OpenCode has no read-only mode. `full-access` is an agent Gugu declares in the config document. */
export const OPENCODE_PERMISSION_MODES = {
  plan: { id: 'plan' },
  edit: { id: 'build' },
  'full-access': { id: 'full-access' },
} satisfies ProviderPermissionModeMap;
