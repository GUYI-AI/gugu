import type { SessionConfig } from '@shared/core/sessions/session-config';

/** The config of a session whose first turn ran: a later first start on a new engine session must not do that work again. */
export function withoutFirstLine(config: SessionConfig) {
  const { initialPrompt: _prompt, initialMessageId: _owed, ...rest } = config;
  return rest;
}
