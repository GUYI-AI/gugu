import type { CanonicalHookEvent } from '@gugu/session-core/agents/plugins';
import { parseEventModuleHook } from '../../helpers/event-module-hook-events';
import { opencodeFamilyListedTitle } from '../../helpers/opencode-family-title';

/** What the status plugin (`status-plugin-file.ts`) posts. */
export function parseOpencodeHook(eventType: string, body: Record<string, unknown>): CanonicalHookEvent {
  if (eventType !== 'title') return parseEventModuleHook(eventType, body);
  if (typeof body.title !== 'string') throw new Error('title event carries no title');
  const title = opencodeFamilyListedTitle(body.title);
  return title ? { kind: 'title', title } : { kind: 'ignore' };
}
