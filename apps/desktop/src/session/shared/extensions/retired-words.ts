/**
 * Manifest words and fields the host no longer offers, which an installed App may still declare. They are dropped before
 * the manifest schema reads the manifest (`safeParseExtensionManifest`): the App keeps parsing, and nothing is granted for
 * them. Each entry says when and why it retired. Only what is listed here is dropped; any other unknown word or field still
 * fails the manifest.
 */
const ASSISTANT = '2026-12-01: the retired personal assistant’s';

export const RETIRED_CAPABILITIES: Readonly<Record<string, string>> = {
  'chat:work': `${ASSISTANT} work list (API 46)`,
  'chat:schedules': `${ASSISTANT} schedule list and change notifications (API 43)`,
  'chat:schedules:control': `${ASSISTANT} schedule management (API 43)`,
  'assistant:status': `${ASSISTANT} status (API 44)`,
  'assistant:open': `${ASSISTANT} host pages (API 44)`,
  'assistant:rename': `${ASSISTANT} rename (API 44)`,
  'chat:resources': `${ASSISTANT} panel resources (API 42)`,
  'chat:resources:write': `${ASSISTANT} panel resources (API 42)`,
  'chat:voice-notes:record': `${ASSISTANT} voice-note recorder (API 47)`,
  'chat:voice-notes:manage': `${ASSISTANT} voice notes (API 50)`,
};

/** The binding actions of the same retirements (unread-binding.ts `BINDING_ACTION_CAPABILITY`). */
export const RETIRED_BINDING_ACTIONS: Readonly<Record<string, string>> = {
  work: RETIRED_CAPABILITIES['chat:work']!,
  schedules: RETIRED_CAPABILITIES['chat:schedules']!,
  'schedules:control': RETIRED_CAPABILITIES['chat:schedules:control']!,
  'assistant-status': RETIRED_CAPABILITIES['assistant:status']!,
  'assistant-open': RETIRED_CAPABILITIES['assistant:open']!,
  'assistant-rename': RETIRED_CAPABILITIES['assistant:rename']!,
  resources: RETIRED_CAPABILITIES['chat:resources']!,
  'resources:write': RETIRED_CAPABILITIES['chat:resources:write']!,
  'voice-notes:record': RETIRED_CAPABILITIES['chat:voice-notes:record']!,
  'voice-notes:manage': RETIRED_CAPABILITIES['chat:voice-notes:manage']!,
};

/**
 * Retired fields: where the field sits, which of its values retired (every value when `value` is absent), and why. A field
 * is dropped only with a listed value; with any other it stays, and the schema judges it.
 */
export const RETIRED_FIELDS: ReadonlyArray<{ path: string; value?: string; reason: string }> = [
  { path: 'contributes.assistantRules', reason: `${ASSISTANT} product rules (API 45)` },
  { path: 'contributes.conversationSurface.header', value: 'assistant', reason: `${ASSISTANT} row above its chat (API 46)` },
  { path: 'contributes.conversationSurface.composerActions', reason: `${ASSISTANT} composer entries, drawn only in its chat (API 48)` },
  { path: 'permissions.bindings[].domains', reason: `${ASSISTANT} panel resource domains (API 42)` },
];

const live = (table: Readonly<Record<string, string>>) => (word: unknown) => typeof word !== 'string' || !Object.hasOwn(table, word);
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** `value` without the retired field at `path` (segments; `[]` maps over an array). */
function withoutField(value: unknown, path: readonly string[], retired: string | undefined): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return value;
  if (head.endsWith('[]')) {
    const key = head.slice(0, -2);
    if (!isObject(value) || !Array.isArray(value[key])) return value;
    return { ...value, [key]: (value[key] as unknown[]).map((item) => withoutField(item, rest, retired)) };
  }
  if (!isObject(value) || !Object.hasOwn(value, head)) return value;
  if (rest.length > 0) return { ...value, [head]: withoutField(value[head], rest, retired) };
  if (retired !== undefined && value[head] !== retired) return value;
  const { [head]: _dropped, ...kept } = value;
  return kept;
}

/** The manifest as parsed: the same object, without retired capabilities, binding actions and fields. */
export function withoutRetiredWords(raw: unknown): unknown {
  if (!isObject(raw)) return raw;
  let manifest: unknown = raw;
  for (const field of RETIRED_FIELDS) manifest = withoutField(manifest, field.path.split('.'), field.value);
  const permissions = (manifest as { permissions?: unknown }).permissions;
  if (!isObject(permissions)) return manifest;
  const { capabilities, bindings } = permissions;
  return {
    ...(manifest as Record<string, unknown>),
    permissions: {
      ...permissions,
      ...(Array.isArray(capabilities) ? { capabilities: capabilities.filter(live(RETIRED_CAPABILITIES)) } : {}),
      ...(Array.isArray(bindings) ? {
        bindings: bindings.map((binding: unknown) => isObject(binding) && Array.isArray(binding.actions)
          ? { ...binding, actions: binding.actions.filter(live(RETIRED_BINDING_ACTIONS)) }
          : binding),
      } : {}),
    },
  };
}
