/**
 * Manifest words the host no longer offers, which an installed App may still declare. They are dropped before the
 * manifest schema reads the manifest (`safeParseExtensionManifest`): the App keeps parsing, and nothing is granted for
 * them. Each entry says when and why it retired. Only the words listed here are dropped; any other unknown word still
 * fails the manifest.
 */
export const RETIRED_CAPABILITIES: Readonly<Record<string, string>> = {
  'chat:work': '2026-12-01: the retired personal assistant’s work list (API 46)',
};

/** The binding actions of the same retirements (unread-binding.ts `BINDING_ACTION_CAPABILITY`). */
export const RETIRED_BINDING_ACTIONS: Readonly<Record<string, string>> = {
  work: '2026-12-01: the retired personal assistant’s work list (API 46)',
};

const live = (table: Readonly<Record<string, string>>) => (word: unknown) => typeof word !== 'string' || !Object.hasOwn(table, word);

/** The manifest as parsed: the same object, its declared capabilities and binding actions without retired words. */
export function withoutRetiredWords(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const permissions = (raw as { permissions?: unknown }).permissions;
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) return raw;
  const { capabilities, bindings } = permissions as { capabilities?: unknown; bindings?: unknown };
  return {
    ...raw,
    permissions: {
      ...permissions,
      ...(Array.isArray(capabilities) ? { capabilities: capabilities.filter(live(RETIRED_CAPABILITIES)) } : {}),
      ...(Array.isArray(bindings) ? {
        bindings: bindings.map((binding: unknown) => binding && typeof binding === 'object' && Array.isArray((binding as { actions?: unknown }).actions)
          ? { ...binding, actions: (binding as { actions: unknown[] }).actions.filter(live(RETIRED_BINDING_ACTIONS)) }
          : binding),
      } : {}),
    },
  };
}
