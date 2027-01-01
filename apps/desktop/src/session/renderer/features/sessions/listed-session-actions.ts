// Archive and rename of a listed session whose computer may be away (off, asleep, unlinked). Both are cloud facts of its
// agent, written there without waking or waiting for the computer, which adopts them when it is back. A session with no
// agent has no cloud record: only its computer can do it.
import { createElement } from 'react';
import { messageForUser } from '@/lib/userFacingError';
import { remoteHostReachable } from '@/session/shared/remote-hosts';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { withMountedSession } from '@renderer/features/sidebar/with-mounted-session';
import { toast } from '@renderer/lib/hooks/use-toast';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { showModal } from '@renderer/lib/modal/modal-provider';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { log } from '@renderer/utils/logger';
import { archiveSessionNow, confirmArchive } from './archive-session-flow';
import { offerArchiveUndo } from './archive-undo-toast';
import { ArchivedToastHint } from './archived-toast-hint';
import { leaveSessionView } from './leave-session-view';
import { sessionDescendantIds } from './session-descendants';
import { sessionAgentBindings } from './stores/session-agent-bindings';

// The shell's cloud writers, loaded when one is used: the sidebar's modules do not start a cloud client.
const cloudArchival = () => import('@/lib/agents/cloudArchival');

/** The computer holding this project when it cannot be asked now (the criterion Contacts uses); null otherwise. */
function awayMachine(projectId: string): string | null {
  const machine = machineRegistry.machineOf(projectId);
  const device = machine ? remoteHostsStore.device(machine) : null;
  return device && !remoteHostReachable(device) ? machine : null;
}

const agentOf = (machine: string, sessionId: string): string | null =>
  remoteHostsStore.session(machine, sessionId)?.agent?.userId ?? sessionAgentBindings.bindingFor(sessionId)?.agentUserId ?? null;

type Target = { projectId: string; sessionId: string; agentUserId: string | null };

function descendantsOf(sessionId: string): Target[] {
  const listed = new Map(remoteHostsStore.allListedSessions().map(({ deviceId, summary }) => [summary.conversationId, { deviceId, summary }]));
  const edges = new Map([...listed].map(([id, { summary }]) => [id, { data: { parentSessionId: summary.parentConversationId } }]));
  return sessionDescendantIds(edges, sessionId).map((id) => {
    const { deviceId, summary } = listed.get(id)!;
    return { projectId: summary.projectId, sessionId: id, agentUserId: agentOf(deviceId, id) };
  });
}

async function undo(agentUserIds: readonly string[]): Promise<void> {
  try {
    const { restoreAgentInCloud } = await cloudArchival();
    for (const agentUserId of agentUserIds) await restoreAgentInCloud(agentUserId);
  } catch (error) {
    log.error('Failed to undo a cloud archive', { agentUserIds, error });
    toast({ title: translateSessionMessage('session.archiveUndoFailed'), description: messageForUser(error), variant: 'destructive' });
  }
}

async function archive(targets: readonly Target[], removeSocialIdentity: boolean): Promise<void> {
  const inCloud: string[] = [];
  try {
    for (const { projectId, sessionId, agentUserId } of targets) {
      if (!agentUserId) {
        withMountedSession(projectId, sessionId, () => archiveSessionNow({ sessionId, withChildren: false, removeSocialIdentity }));
        continue;
      }
      await (await cloudArchival()).archiveAgentInCloud(agentUserId, { leaveGroups: removeSocialIdentity });
      inCloud.push(agentUserId);
      leaveSessionView(sessionId);
    }
  } catch (error) {
    log.error('Failed to archive in the cloud', { error });
    toast({ title: translateSessionMessage('session.archiveTaskFailed'), description: messageForUser(error), variant: 'destructive' });
  }
  offerArchiveUndo(inCloud.length, () => undo(inCloud), createElement(ArchivedToastHint));
}

/**
 * `here` is the entry's own archive on a computer that can be asked. Away, the same confirmation is asked at once and
 * `then` runs as soon as it is answered.
 */
export function archiveListedSession(
  projectId: string,
  sessionId: string,
  here: () => void,
  { withChildrenChoice = true, then }: { withChildrenChoice?: boolean; then?: () => void } = {}
): void {
  const machine = awayMachine(projectId);
  if (!machine) return withMountedSession(projectId, sessionId, here);
  const root: Target = { projectId, sessionId, agentUserId: agentOf(machine, sessionId) };
  const children = withChildrenChoice ? descendantsOf(sessionId) : [];
  confirmArchive({
    childCount: children.length,
    proceed: (withChildren, removeSocialIdentity) => {
      // Leaves first, the one asked for last.
      void archive(withChildren ? [...children.reverse(), root] : [root], removeSocialIdentity);
      then?.();
    },
  });
}

/** `here` opens the entry's own rename on a computer that can be asked. */
export function renameListedSession(projectId: string, sessionId: string, here: () => void): void {
  const machine = awayMachine(projectId);
  const agentUserId = machine ? agentOf(machine, sessionId) : null;
  if (!machine || !agentUserId) return here();
  showModal('renameSessionModal', {
    sessionId,
    currentTitle: remoteHostsStore.session(machine, sessionId)?.title ?? '',
    rename: async (name: string) => {
      const { contactsService } = await import('@/lib/contacts');
      await contactsService.updateOwnedAgentProfile(agentUserId, { display_name: name });
    },
  });
}
