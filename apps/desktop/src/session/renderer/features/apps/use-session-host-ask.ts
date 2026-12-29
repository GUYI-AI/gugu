import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ComposerPermissionRequest } from '@gugu/session-ui/react/components';
import type { AskSource, RecordCursor, Settlement, SessionpageSessionEvent } from '@gugu/session-core/session-record/contract';
import { sessionpageSessionTimelineChannel } from '@shared/core/session-timeline/sessionTimelineEvents';
import { appInstallAskOf } from '@shared/extensions/host-actions';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { toast } from '@renderer/lib/hooks/use-toast';
import { onMachineEvent, rpcOn } from '@renderer/lib/ipc';
import { onMachineReconnected } from '@renderer/lib/machine-clients';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { answerAppInstall, answeredTooLate, sessionWaitsOnApproval } from './app-install-approval';
import { hostAskWords } from './host-ask-words';
import { latestAgentQuestion } from '../../../../lib/agents/agentQuestion';
import { batchDiscontinuity, mergeSettlements } from '@/components/session-watch/agent-watch-store';

/** The host's approvals the band answers (an agent's question has its own card). */
const HOST_APPROVALS: readonly AskSource[] = ['app-install', 'device-capability', 'sandbox-host'];

/**
 * D-31 (L11 复核 67) The ask the host keeps pending on this session's timeline — an App install it asks for the agent — for
 * the session page's band, here or for a session another desktop runs (the timeline is read on that machine). A chat-UI
 * session's own approvals stay where they are (the runtime's queue); the host's are the timeline's, for either kind.
 */
export function useSessionHostAsk(
  sessionId: string | null,
  sources: readonly AskSource[],
  includeDiscussion = false,
  /**
   * The settlements the page's own feed already follows (`AcpChatStore.hostSettlements`). Given, the ask is read off them
   * and nothing more is read from the machine; over a device link a second subscription doubles every push of the session.
   */
  held?: Readonly<Record<string, Settlement>> | null,
): Settlement | null {
  const [ask, setAsk] = useState<Settlement | null>(null);
  const following = held == null;
  const heldAsk = useMemo(() => held && sessionId ? askOf(held, sources, includeDiscussion) : null,
    [sessionId, held, sources, includeDiscussion]);
  useEffect(() => setAsk(null), [sessionId, following]);
  useEffect(() => {
    if (!sessionId || !following) return;
    let settlements: Readonly<Record<string, Settlement>> = {};
    const take = (next: Readonly<Record<string, Settlement>>) => {
      settlements = next;
      setAsk(askOf(settlements, sources, includeDiscussion));
    };
    const machine = machineRegistry.machineOf(sessionId);
    const there = rpcOn(machine);
    let close = () => undefined as void;
    // @@@host-ask-reread: one snapshot and subscription per epoch. Read again on skipped seqs, an epoch reset, or
    // the machine's host reachable again (it no longer holds this subscription). A closed epoch drops its late snapshot and closes its late subscription.
    const open = () => {
      close();
      const subscriptionId = crypto.randomUUID();
      let current = true;
      let cursor: RecordCursor | null = null;
      // Listen first: an ask between the snapshot and the subscription must not slip past. On that machine's line: a
      // subscription id names no machine, so `events.on` would hear this computer only.
      const off = onMachineEvent<SessionpageSessionEvent>(machine, { name: `${sessionpageSessionTimelineChannel.name}.${subscriptionId}` }, (event) => {
        const result = event.result;
        if (!result.ok) {
          cursor = result.snapshot.cursor;
          take(mergeSettlements({}, result.snapshot.settlements));
          return;
        }
        const { batch } = result;
        if (batchDiscontinuity(cursor, batch)) return open();
        // Only a batch that moves forward may reopen an answered ask; a replay may not (`mergeSettlements`).
        const newer = !cursor || batch.cursor.seq > cursor.seq;
        if (newer) cursor = batch.cursor;
        take(mergeSettlements(settlements, batch.settlements, newer));
      });
      const unsubscribe = () => there.sessionTimeline.sessionUnsubscribe({ subscriptionId });
      close = () => {
        current = false;
        off();
        void unsubscribe().catch(() => undefined);
      };
      void (async () => {
        const snapshot = await there.sessionTimeline.sessionSnapshot({ conversationId: sessionId, limit: 1 });
        if (!current) return;
        if (!snapshot.ok) throw new Error(`sessionSnapshot refused: ${snapshot.error.code}: ${snapshot.error.message}`);
        cursor = snapshot.value.cursor;
        take(mergeSettlements({}, snapshot.value.settlements));
        const subscribed = await there.sessionTimeline.sessionSubscribe({ conversationId: sessionId, subscriptionId, cursor: snapshot.value.cursor, terminalPatch: true });
        // Closed while subscribing: its unsubscribe went first, so this subscription would stay open with nobody listening.
        if (!current) return void await unsubscribe();
        if (!subscribed.ok) throw new Error(`sessionSubscribe refused: ${subscribed.error.code}: ${subscribed.error.message}`);
      })().catch((error: unknown) =>
        log.warn('Host asks of this session could not be read', { sessionId, error: error instanceof Error ? error.message : String(error) })
      );
    };
    open();
    const offBack = onMachineReconnected(machine, open);
    return () => {
      offBack();
      close();
    };
  }, [sessionId, sources, includeDiscussion, following]);
  return following ? ask : heldAsk;
}

function askOf(settlements: Readonly<Record<string, Settlement>>, sources: readonly AskSource[], includeDiscussion: boolean): Settlement | null {
  const matches = ({ origin }: Settlement) => origin && sources.includes(origin.source);
  return includeDiscussion
    ? latestAgentQuestion(Object.fromEntries(Object.entries(settlements).filter(([, item]) => matches(item))))
    : Object.values(settlements).find((item) => matches(item) && item.state === 'pending') ?? null;
}

/**
 * D-31 That ask as the session's approval band — one band, read and answered one way, on a chat-UI session's composer and
 * under a terminal session's terminal (125 10-06: whoever watches the session on the session page answers it there). Who asks
 * for what; 「不装」 answers at once, 「查看并安装」 opens this device's own sheet (naming the machine the session runs on when
 * that is another one); the answer goes to the session's `respond`, and 「已经不等了」 when the ask was withdrawn first.
 * `held`: the settlements the page's own feed already follows — the ask is read off them as soon as they hold it. Without
 * them the timeline is read only while the session waits on an approval (`session`: its status as the host wrote it) — an
 * open panel reads nothing otherwise.
 */
export function useHostAskBand(
  sessionId: string | null,
  session: { status: string | null; detail: string | null } | null | undefined,
  held: Readonly<Record<string, Settlement>> | null | undefined,
  restoreNote: (text: string) => void,
): { request: ComposerPermissionRequest; resolve: (optionId: string | null, note?: string) => Promise<void> | undefined } | null {
  const { translate } = useSessionMessages();
  const ask = useSessionHostAsk(held || sessionWaitsOnApproval(session) ? sessionId : null, HOST_APPROVALS, false, held);
  const install = appInstallAskOf(ask?.origin);
  const itemId = ask?.itemId;
  const machineId = sessionId ? machineRegistry.machineOf(sessionId) : null;
  const machine = machineId ? remoteHostsStore.device(machineId)?.label ?? machineId : undefined;
  const words = hostAskWords(ask?.origin, translate, machine);
  const known = words !== null;
  const resolve = useCallback(
    (optionId: string | null, note?: string) => {
      if (!optionId || !sessionId || !itemId || !known) return;
      const respond = async (answer: { optionId: string; digest?: string }) => {
        const result = await rpcOn(machineId).sessionTimeline.sessionRespond({ conversationId: sessionId, itemId, kind: 'permission', by: 'desktop', ...answer, ...(note ? { note } : {}) });
        if (!result.ok) {
          if (note && result.error.code === 'note_not_sent') restoreNote(note);
          throw Object.assign(new Error(result.error.message), { code: result.error.code });
        }
        return result;
      };
      return (install ? answerAppInstall({ itemId, ask: install, optionId, machine, respond }) : respond({ optionId }))
        .then((result) => {
          if (answeredTooLate(result)) toast({ title: translate('apps.consentNoLongerWaiting') });
        })
        .catch((error: unknown) => {
          const title = error instanceof Error
            ? 'code' in error && error.code === 'session_not_found'
              ? translate('remoteHost.condition.sessionGone', { device: machine ?? translate('session.deviceLocal') })
              : error.message
            : String(error);
          toast({ title, variant: 'destructive' });
        });
    },
    [sessionId, itemId, install, known, machine, machineId, restoreNote, translate]
  );
  if (!ask || !words) return null;
  return {
    resolve,
    request: {
      requestId: ask.itemId,
      title: words.title,
      about: words.about,
      options: (ask.options ?? []).map((option) => ({
        optionId: option.optionId,
        name: option.name,
        kind: option.kind ?? '',
        label: words.label(option.optionId),
      })),
    },
  };
}
