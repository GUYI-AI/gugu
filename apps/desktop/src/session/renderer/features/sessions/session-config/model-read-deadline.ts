import { useEffect, useState } from 'react';
import { useSessionInputNotice } from '../session-input-notice';

/** How long a new agent's model readings may stay unanswered before the composer says so and offers a retry. */
export const MODEL_READ_DEADLINE_MS = 15_000;

/**
 * @@@model-read-deadline - the first message waits for the chosen agent's models (`modelKnown`). Its readings are IPC
 * reads with no deadline of their own: one that never answers would hold the send forever, unsaid. Past the deadline the
 * composer says so and offers a retry, which asks every reading again and starts a new deadline. The send stays held:
 * ❌ a default picked on deadline, which nobody chose.
 */
export function useModelReadDeadline({ waiting, readKey, title, retryLabel, retry }: {
  /** A provider is chosen and its models are not known yet. */
  waiting: boolean;
  /** The readings waited for (machine, agent, leg): another one starts its own deadline. */
  readKey: string;
  title: string;
  retryLabel: string;
  /** Asks every reading again, past any read still on its way. */
  retry: () => void;
}): void {
  const [attempt, setAttempt] = useState(0);
  const [stalled, setStalled] = useState<string | null>(null);
  const deadlineKey = `${readKey}#${attempt}`;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setStalled(deadlineKey), MODEL_READ_DEADLINE_MS);
    return () => clearTimeout(timer);
  }, [waiting, deadlineKey]);
  useSessionInputNotice(`session-model-read:${readKey}`, waiting && stalled === deadlineKey ? {
    title, tier: 'warning', attempt: deadlineKey,
    action: { label: retryLabel, onClick: () => { setAttempt(value => value + 1); retry(); } },
  } : null);
}
