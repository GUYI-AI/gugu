import { stableStringify } from '@gugu/session-wire';
import type { FsWatchKey } from '../api';

export function keyId(key: FsWatchKey): string {
  return stableStringify(key);
}
