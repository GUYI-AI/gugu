import { isQuestionCardSettlement, type QuestionCardResult } from '@gugu/core/shared/ui/agentCardModels';
import type { AskCardRecord } from '../session/main/core/asks/ask-cards';

type Auth = { userId: string; accessToken: string };

/** The host's durable records are the outbox: a restart or failed RPC cannot lose a terminal card update. */
export function createQuestionCardSync(deps: {
  auth: () => Promise<Auth | null>;
  records: () => AskCardRecord[];
  publish: (auth: Auth, messageId: string, result: QuestionCardResult) => Promise<unknown>;
  committed: (record: AskCardRecord) => void;
  failed: (error: unknown) => void;
}) {
  let flight: Promise<void> | null = null, again = false, waiting = false, stopped = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  const wake = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (flight) { again = true; return flight; }
    if (retry) { clearTimeout(retry); retry = null; }
    flight = (async () => {
      do {
        again = false; waiting = false;
        const auth = await deps.auth();
        if (!auth || stopped) return;
        for (const record of deps.records()) {
          const { result } = record;
          if (!result || record.synced || record.ownerUserId !== auth.userId) continue;
          try {
            const current = await deps.auth();
            if (!current || current.userId !== auth.userId || stopped) return;
            const confirmed = await deps.publish(current,record.messageId,result);
            if (!isQuestionCardSettlement(confirmed) || confirmed.state !== result.state) throw new Error('Question card settlement was not confirmed');
            if (result.state === 'answered' && (confirmed.state !== 'answered' || confirmed.answers.length !== result.answers.length
              || confirmed.answers.some((answer,index) => JSON.stringify([answer.selected,answer.other ?? '',answer.skipped === true])
                !== JSON.stringify([result.answers[index].selected,result.answers[index].other ?? '',result.answers[index].skipped === true])))) throw new Error('Question card already has different answers');
            deps.committed(record);
          } catch (error) { waiting = true; deps.failed(error); }
        }
      } while (again && !stopped);
    })().catch(error => { waiting = true; deps.failed(error); }).finally(() => {
      flight = null;
      if (waiting && !stopped) { retry = setTimeout(() => { retry = null; void wake(); },30_000); retry.unref(); }
    });
    return flight;
  };
  return { wake, cloudAnswered: () => { if (waiting && !flight && !retry) void wake(); }, stop: () => { stopped = true; if (retry) clearTimeout(retry); } };
}
