import { SURFACE_STATUSES } from '@session-ui/theme/core/contract/roles';
import { vars } from '@session-ui/theme/core/contract/contract.css';

const toCamel = (s: string) => s.replace(/-([a-z0-9])/g, (_: string, c: string) => c.toUpperCase());
const vv = vars as unknown as Record<string, string>;

/**
 * Returns a vars object that rebinds each status surface's effective cascade
 * vars to the per-scope generated tokens for the given elevation scope name.
 * Spread this into the elevation scope class's `vars` block so any status room
 * nested inside (or applied on the same element) uses the canvas-matched tint.
 */
export function statusRebindings(scope: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const status of SURFACE_STATUSES) {
    for (const sub of ['', '-hover', '-selected', '-border', '-foreground']) {
      const effectiveKey = toCamel(`surface-${status}${sub}`);
      const scopeKey = toCamel(`surface-${status}-${scope}${sub}`);
      result[vv[effectiveKey]] = vv[scopeKey];
    }
  }
  return result;
}
