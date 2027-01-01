import { createElement, useRef, useState } from 'react';
import { toast } from '@renderer/lib/hooks/use-toast';
import { rpcOn } from '@renderer/lib/ipc';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';
import { log } from '@renderer/utils/logger';
import { PERMANENT_DELETE_UNDO_MS, PermanentDeleteRun, type DeleteFailureReason } from '../sessions/permanent-delete-flow';
import { machineArg } from './history-machine-arg';
import type { ArchivedAgent } from './use-archived-agents';
import { UndoCountdownNotice, type UndoCountdownControl } from './undo-countdown-notice';
import { undoNoticeClock } from './undo-notice-clock';

const WHY_KEY: Record<DeleteFailureReason, SessionMessageLookupKey> = {
  not_found: 'sessionHistory.whyNotFound',
  not_archived: 'sessionHistory.whyNotArchived',
  cloud_unconfirmed: 'sessionHistory.whyCloudUnconfirmed',
  restored: 'sessionHistory.whyRestored',
  failed: 'sessionHistory.whyLocalFailed',
  no_receipt: 'sessionHistory.whyNoReceipt',
  unreachable: 'sessionHistory.whyUnreachable',
};
const UNDO_NOTICE_KEY = 'session-history-permanent-delete';
/** 撤销提示的停留远长于撤销窗口(窗口说了算,到点由 beforeDelete 收;两头怎么同步见 undo-notice-clock),也就不长关闭钮。 */
const UNDO_NOTICE_DWELL_MS = 10 * 60 * 1000;

export function useArchiveDelete(refresh: () => Promise<void>) {
  const { translate: t } = useSessionMessages();
  const pendingDelete = useRef<PermanentDeleteRun | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const deleteOne = (agent: ArchivedAgent, retry = false) => {
    if (agent.offline || !agent.sessionId) return;
    pendingDelete.current?.commitNow();
    setHidden(old => new Set(old).add(agent.key));
    const unhide = () => setHidden(old => {
      const next = new Set(old);
      next.delete(agent.key);
      return next;
    });
    const listeners = new Set<(paused: boolean) => void>();
    const noticeClock = undoNoticeClock(UNDO_NOTICE_KEY, () => run);
    const run = new PermanentDeleteRun({
      targets: [{ key: agent.key, machine: machineArg(agent.machine), projectId: agent.projectId, sessionId: agent.sessionId }],
      withChildren: false,
      undoMs: retry ? 0 : PERMANENT_DELETE_UNDO_MS,
      deleteOn: (machine, targets, options) => rpcOn(machine).sessions.permanentlyDeleteSessions(targets, options),
      onCallFailed: (machine, error) => log.warn('Permanent delete failed', { machine, error: String(error) }),
      onChange: snapshot => {
        if (snapshot.phase === 'undo') for (const listener of listeners) listener(snapshot.undoPaused);
        else if (pendingDelete.current === run) pendingDelete.current = null;
      },
      beforeDelete: retry ? undefined : noticeClock.beforeDelete,
    });
    if (!retry) {
      pendingDelete.current = run;
      const control: UndoCountdownControl = {
        totalMs: PERMANENT_DELETE_UNDO_MS,
        remainingMs: () => run.snapshot().undoRemainingMs,
        pause: (reason) => run.pauseUndo(reason),
        resume: (reason) => run.resumeUndo(reason),
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
      toast({
        key: UNDO_NOTICE_KEY,
        title: t('sessionHistory.deletedOne', { title: agent.title }),
        description: createElement(UndoCountdownNotice, { text: t('sessionHistory.deletedDesc'), control }),
        duration: UNDO_NOTICE_DWELL_MS,
        ...noticeClock.notice,
        action: {
          label: t('sessionHistory.undo'),
          onClick: () => {
            if (!run.undo()) return;
            if (pendingDelete.current === run) pendingDelete.current = null;
            unhide();
            toast({ title: t('sessionHistory.backInArchived') });
          },
        },
      });
    }
    void run.finished.then(async (end) => {
      if (end.phase === 'undone') return;
      await refresh();
      unhide();
      const failure = end.failed[0];
      if (failure) {
        toast({
          title: t('sessionHistory.failedDeleted', { count: 1 }),
          description: t(WHY_KEY[failure.reason], { device: agent.device }),
          variant: 'destructive',
          duration: Infinity,
          action: { label: t('common.retry'), onClick: () => deleteOne(agent, true) },
        });
      } else if (retry) {
        toast({ title: t('sessionHistory.retrySucceeded') });
      }
    });
    run.start();
  };
  return { hidden, deleteOne };
}
