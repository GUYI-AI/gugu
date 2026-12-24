import { CN_BUILD } from '@gugu/core/shared/region';

/** The China edition does not import from other apps: neither their sessions nor their configuration. */
export function assertImportOffered(): void {
  if (CN_BUILD) throw new Error('This edition does not import from other apps');
}
