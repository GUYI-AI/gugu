/**
 * A stored secret this computer cannot decrypt: its key is not the one the secret was sealed with, or the sealed bytes are
 * damaged. Only entering the secret again helps, unlike a secure storage that is unavailable for now.
 */
export class SecretUnreadableError extends Error {
  override readonly name = 'SecretUnreadableError';
}

/** For a reader that asks to connect again where there is no secret: one that cannot be decrypted is the same to it. */
export function unreadableAsNone(error: unknown): null {
  if (error instanceof SecretUnreadableError) return null;
  throw error;
}
