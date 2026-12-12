import type { ProviderPermissionModeMap } from '@gugu/session-core/acp/models/permissions';

/**
 * Copilot's permission option is `allow_all` (category `permissions`): off / auto / on, on its own screen
 * Manual / Assisted / Allow All. Its `mode` option (agent / plan / autopilot) is how it works, not what it may do.
 *
 * Measured by effect on @github/copilot 1.0.124 (`--acp`, local model; one shell command and one new file per session,
 * the client rejecting every request, so "asked" means "not done"):
 *  - `off`: asks before both.
 *  - `on`: does both without asking.
 *  - `on`, then `off` again: asks before both. Every change is read back in the response.
 *  - `mode=plan`: does neither, also with `allow_all=on`. `mode=autopilot`: sets `allow_all=on` itself and then keeps
 *    going on its own for up to five more turns, which full access does not mean.
 *
 * No `edit` tier: nothing lets files through and still asks for commands. `auto` (a model approves what it judges safe)
 * is not offered: not measured.
 */
export const COPILOT_PERMISSION_MODES = {
  'read-only': { id: 'off' },
  'full-access': { id: 'on' },
} satisfies ProviderPermissionModeMap;
