import type { PendingRequest, QuestionAnswer } from '@gugu/session-core/session-record/contract';

export type AskAnswer = { optionId: string; by: string; answers?: readonly QuestionAnswer[]; digest?: string };
export type AskEntry = {
  request: PendingRequest & { origin: NonNullable<PendingRequest['origin']> };
  /** Why this answer cannot be taken (it stays asked), or null. */
  refuse?: (answer: AskAnswer) => string | null;
  answered: (answer: AskAnswer) => void;
  withdraw: () => void;
  detach: () => void;
};
export const hostAsks = new Map<string, Map<string, AskEntry>>();
