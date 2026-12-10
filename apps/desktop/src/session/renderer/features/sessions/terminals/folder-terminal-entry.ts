import { chatPageOrigin } from '@renderer/features/chats/chat-tabs/chat-layouts';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { directToolsUnavailableText, remoteWorkspaceTools } from '@renderer/features/remote-hosts/workspace/remote-workspace-routing';
import { fetchAppSettingValue } from '@renderer/features/settings/app-settings-client';
import { toast } from '@renderer/lib/hooks/use-toast';
import { aliasFixedId } from '@renderer/lib/machine-routing';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { messageForUser } from '@/lib/userFacingError';
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@shared/core/projects/session-home-project';
import type { FolderTerminalOffer } from '@shared/extensions/host-actions';
import { workspaceReachLabel } from '../workspace-backend/workspace-surface';
import { terminalRegistry, type TerminalFolder } from '../stores/terminal-registry';

export async function folderTerminalOffer(deviceId: string | null): Promise<FolderTerminalOffer> {
  if ((await fetchAppSettingValue('terminal')).enabled !== true) return null;
  if (!deviceId) return { ok: true };
  const unreachable = workspaceReachLabel(aliasFixedId(IMPLICIT_SESSION_HOME_PROJECT_ID, deviceId));
  if (unreachable) return { ok: false, reason: unreachable };
  const device = remoteHostsStore.device(deviceId) ?? null;
  if (!remoteWorkspaceTools(device).includes('terminal')) return { ok: false, reason: directToolsUnavailableText(device, translateSessionMessage) };
  return { ok: true };
}

export function openFolderTerminal(tabId: string, folder: TerminalFolder, name: string): void {
  const source = chatPageOrigin(tabId);
  if (!source) throw new Error('This chat page is no longer open');
  const terminals = terminalRegistry.folder(folder);
  const { id, created } = terminals.createTerminal({ id: crypto.randomUUID(), projectId: terminals.projectId, sessionId: terminals.sessionId, name });
  source.pane.open('terminal', { terminalId: id, folder }, { from: source.tabId, intent: 'newTab' });
  // An older Gugu answers a folder scope as a session it has not mounted: say that machine is too old.
  created.catch((error: unknown) => {
    const tooOld = folder.deviceId && error instanceof Error && error.message.includes('Session not mounted');
    const description = tooOld
      ? translateSessionMessage('remoteHost.notice.serverTooOld', { device: remoteHostsStore.device(folder.deviceId!)?.label ?? folder.deviceId! })
      : messageForUser(error);
    toast({ title: translateSessionMessage('terminal.createFailed'), description, tier: 'error' });
  });
}
