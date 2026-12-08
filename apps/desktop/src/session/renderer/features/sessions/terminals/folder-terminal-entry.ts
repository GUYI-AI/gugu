import { chatPageOrigin } from '@renderer/features/chats/chat-tabs/chat-layouts';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { directToolsUnavailableText, remoteToolReach, remoteWorkspaceTools } from '@renderer/features/remote-hosts/workspace/remote-workspace-routing';
import { fetchAppSettingValue } from '@renderer/features/settings/app-settings-client';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import type { FolderTerminalOffer } from '@shared/extensions/host-actions';
import { chatFolderTerminals, type FolderTerminalPlace } from './folder-terminals';

/**
 * Whether the group folder page offers 「在此目录开终端」 for a folder on `deviceId` (null: this computer). Not at all while
 * the terminal switch (设置 → 通用 → 终端) is off, as every terminal entry; for another machine, the same reach a session's
 * terminal there has (`remoteWorkspaceTools`) and, when it has none, the same reason said.
 */
export async function folderTerminalOffer(deviceId: string | null): Promise<FolderTerminalOffer> {
  if ((await fetchAppSettingValue('terminal')).enabled !== true) return null;
  if (!deviceId) return { ok: true };
  const device = remoteHostsStore.device(deviceId) ?? null;
  const reach = remoteToolReach(device, Date.now(), translateSessionMessage);
  if (!reach.ok) return { ok: false, reason: reach.label };
  if (!remoteWorkspaceTools(device).includes('terminal')) return { ok: false, reason: directToolsUnavailableText(device, translateSessionMessage) };
  return { ok: true };
}

/** The folder page that asked (`tabId`, its slot): the terminal opens beside it, in that chat's strip. */
export function openFolderTerminal(tabId: string, place: FolderTerminalPlace): void {
  const source = chatPageOrigin(tabId);
  if (!source) throw new Error('This chat page is no longer open');
  const terminalId = chatFolderTerminals(source.chatId).open(place);
  source.pane.open('terminal', { terminalId }, { from: source.tabId, intent: 'newTab' });
}
