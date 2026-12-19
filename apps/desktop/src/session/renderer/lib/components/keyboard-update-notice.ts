import { readViewState, writeViewState, type ViewPanel } from '@/lib/viewStateTable';

/** A new name each time the keys change for everyone; an account that starts after the change is not told. */
const FLAG = 'keyboard-regions-update';
// Whether the account was told: history, not layout (the view-state table, `seen notice`).
const toldOf = (account: string): ViewPanel => ({ conversation: '', panel: `ui:${FLAG}`, account });

export function takeKeyboardUpdateNotice(account: string | null, previousAccount: string | null, settingsRead: boolean): boolean {
  if (!account || readViewState<{ value: boolean }>(toldOf(account)).value) return false;
  if (account === previousAccount && !settingsRead) return false;
  writeViewState<{ value: boolean }>(toldOf(account), { value: true });
  return account === previousAccount;
}
