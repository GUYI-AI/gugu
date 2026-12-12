import type { SessionCellDeps } from './cell-deps';

export function revertAvailable(revert: SessionCellDeps['revert'], agentVersion: string | undefined): boolean {
  return !!revert && (revert.available?.(agentVersion) ?? true);
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
