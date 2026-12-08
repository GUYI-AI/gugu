import { chatPageOrigin } from '@renderer/features/chats/chat-tabs/chat-layouts';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { machineReachLabel } from '@renderer/features/remote-hosts/workspace/machine-workspace-backend';
import { directToolsUnavailableText, remoteWorkspaceTools } from '@renderer/features/remote-hosts/workspace/remote-workspace-routing';
import { fetchAppSettingValue } from '@renderer/features/settings/app-settings-client';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import type { FolderTerminalOffer } from '@shared/extensions/host-actions';
import { terminalRegistry, type TerminalFolder } from '../stores/terminal-registry';

/**
 * Whether the group folder page offers 「在此目录开终端」 for a folder on `deviceId` (null: this computer). Not at all while
 * the terminal switch (设置 → 通用 → 终端) is off, as every terminal entry; for another machine, the same reading a session's
 * workspace there gets (`machineReachLabel`, then `remoteWorkspaceTools`) and, when it cannot, the same reason said.
 */
export async function folderTerminalOffer(deviceId: string | null): Promise<FolderTerminalOffer> {
  if ((await fetchAppSettingValue('terminal')).enabled !== true) return null;
  if (!deviceId) return { ok: true };
  const unreachable = machineReachLabel(deviceId);
  if (unreachable) return { ok: false, reason: unreachable };
  const device = remoteHostsStore.device(deviceId) ?? null;
  if (!remoteWorkspaceTools(device).includes('terminal')) return { ok: false, reason: directToolsUnavailableText(device, translateSessionMessage) };
  return { ok: true };
}

/** The folder page that asked (`tabId`, its slot): the terminal opens beside it, in that chat's strip, named for the folder. */
export function openFolderTerminal(tabId: string, folder: TerminalFolder, name: string): void {
  const source = chatPageOrigin(tabId);
  if (!source) throw new Error('This chat page is no longer open');
  const terminals = terminalRegistry.folder(folder);
  const { id, created } = terminals.createTerminal({ id: crypto.randomUUID(), projectId: terminals.projectId, sessionId: terminals.sessionId, name });
  source.pane.open('terminal', { terminalId: id, folder }, { from: source.tabId, intent: 'newTab' });
  created.catch(() => undefined);
}
