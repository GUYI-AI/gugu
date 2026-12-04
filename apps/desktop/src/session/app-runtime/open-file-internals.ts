import type { FieldText, OpenFile } from './open-file';
import type { StoredTextSnapshot } from './open-file-snapshot';

export const internals = new WeakMap<object, OpenFile | FieldText | StoredTextSnapshot>();

/**
 * An object whose properties read through to the file behind it — `get` for facts that change
 * (content, status), `value` for verbs. Built from arrow functions, so the file is reached
 * without aliasing `this`.
 */
export function liveObject(props: Record<string, { get: () => unknown } | { value: unknown }>): Record<string, unknown> {
  return Object.defineProperties(
    {},
    Object.fromEntries(Object.entries(props).map(([key, descriptor]) => [key, { ...descriptor, enumerable: true }])),
  ) as Record<string, unknown>;
}
