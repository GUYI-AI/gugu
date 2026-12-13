import type { LoginRefusalReason } from '@gugu/session-core/workspace-server/agent-config';

/** The host declined to start this sign-in and said why, in words written for the person (not a transport failure). */
export class LoginRefusedError extends Error {
  override name = 'LoginRefusedError';

  constructor(message: string, readonly reason?: LoginRefusalReason) {
    super(message);
  }
}
