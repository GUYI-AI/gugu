export type NativeCredentialView = { accessToken: string; expiresAt?: number };
export type NativeCredentialRequest = { useToken?: boolean; unauthorizedToken?: string };
export function createNativeCredentialAuthority<Source, View extends NativeCredentialView>(deps: {
  read: () => Promise<Source | null>;
  project: (source: Source) => View;
  needsRefresh: (source: Source, now: number) => boolean;
  /** 'skipped': another holder of the harness's own refresh lock is renewing it; the current token stays in use. */
  refresh: (before: { accessToken: string }) => Promise<void | 'skipped'>;
  serialize: <T>(work: () => Promise<T>) => Promise<T>;
  now?: () => number;
  isRevoked?: (error: Error) => boolean;
  unusable?: () => Error;
}): (request?: NativeCredentialRequest) => Promise<View | null>;
