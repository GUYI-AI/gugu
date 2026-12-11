import { readInterface, writeInterface } from '@/lib/viewStateTable';

/** A new name each time the keys change for everyone; an account that starts after the change is not told. */
const FLAG = 'keyboard-regions-update';

export function takeKeyboardUpdateNotice(account: string | null, previousAccount: string | null, settingsRead: boolean): boolean {
  if (!account || readInterface<boolean>(FLAG, account)) return false;
  if (account === previousAccount && !settingsRead) return false;
  writeInterface(FLAG, true, account);
  return account === previousAccount;
}
