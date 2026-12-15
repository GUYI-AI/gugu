import { LOCAL_IMPORT_DEVICE } from '@renderer/features/session-import/import-source';

export function machineArg(machine: string): string | null {
  return machine === LOCAL_IMPORT_DEVICE ? null : machine;
}
