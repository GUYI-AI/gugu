/** The host declined to start this sign-in and said why, in words written for the person (not a transport failure). */
export class LoginRefusedError extends Error {
  override name = 'LoginRefusedError';
}
