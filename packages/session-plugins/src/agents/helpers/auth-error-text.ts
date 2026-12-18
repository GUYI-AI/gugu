export function authErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
