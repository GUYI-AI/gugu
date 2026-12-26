import { useEffect, useRef } from 'react';
import type { AskSource, Settlement } from '@gugu/session-core/session-record/contract';
import { passwordAskOf, PASSWORD_ASK_SOURCE, type PasswordRequestView, type PasswordRunRequest } from '@gugu/core/shared/passwordBetaProtocol';
import { mountPasswordRequestCard } from '@gugu/session-chat-ui/password-card';
import { usePasswordVault } from '@/lib/diagnostics/passwordBetaNotifications';
import { initSharedChatContext } from '@renderer/lib/chat/shared-chat-context';
import { sessionWaitsOnApproval } from './app-install-approval';
import { useSessionHostAsk } from './use-session-host-ask';

const PASSWORD: readonly AskSource[] = [PASSWORD_ASK_SOURCE];

/** A password request the page shows as its card with nothing to answer in the composer's approval card: on a computer
 * every one (the card answers its vault); on a phone, which keeps no vault, an allowed run that is running. */
export const drawsPasswordCard = (request: PasswordRequestView | null, mobile: boolean): boolean =>
  !!request && (!mobile || request.kind === 'run' && !!request.running);

/**
 * The session's password_run request still waiting for the person's answer: it takes the composer's place. Once answered
 * the composer comes back and `SessionPasswordRequest` keeps the card above it until the transcript has it.
 */
export function useRunAwaitingAnswer(sessionId: string | null, settlements?: Readonly<Record<string, Settlement>> | null): PasswordRunRequest | null {
  const request = passwordAskOf(useSessionHostAsk(sessionId, PASSWORD, false, settlements)?.origin);
  const { snapshot } = usePasswordVault();
  // Only where it can be answered: the computer holding it, until it is (an allowed run stays asked while it runs).
  return request?.kind === 'run' && snapshot?.runs?.some((value) => value.requestId === request.requestId) ? request : null;
}

/**
 * An Agent's password request (password_save's form, password_fill's approval) waiting in its session: the session's
 * `password` Ask, drawn above the composer as its card, where the person is looking — like an App install's band and an
 * agent's question. The card answers the vault (here, or the desktop that keeps it); the outcome ends the Ask.
 */
export function SessionPasswordRequest({ sessionId, session, settlements, composerHolds }: {
  sessionId: string | null;
  /** The composer is drawing this request in its own place. */
  composerHolds?: string | null;
  /** Its status as the host wrote it: without `settlements`, the timeline is read only while it waits on an approval. */
  session?: { status: string | null; detail: string | null } | null;
  /** What the page's own feed already holds of this session's asks; absent = follow the timeline here. */
  settlements?: Readonly<Record<string, Settlement>> | null;
}) {
  const ask = useSessionHostAsk(settlements || sessionWaitsOnApproval(session) ? sessionId : null, PASSWORD, false, settlements);
  const request = passwordAskOf(ask?.origin);
  if (!sessionId || !request || request.requestId === composerHolds) return null;
  // A run's card keeps the transcript's width in every state; other requests keep the band's inset.
  return <div className={request.kind === 'run' ? 'pt-1' : 'px-2 pt-1'} data-composer-top-band="password"><PasswordRequestDock key={request.requestId} request={request} /></div>;
}

/** The card itself, for any surface that holds the Ask (the session page, the agent's private chat). `onRefuse`: a
 * surface without the vault, where the request can only be turned down. */
export function PasswordRequestDock({ request, onRefuse }: { request: PasswordRequestView; onRefuse?: () => Promise<unknown> }) {
  const host = useRef<HTMLDivElement>(null);
  const refuse = useRef(onRefuse);
  refuse.current = onRefuse;
  // One card per request (the caller keys it): of its payload only `running` changes while it is drawn.
  const running = request.kind === 'run' && request.running;
  useEffect(() => host.current ? mountPasswordRequestCard(host.current, request, initSharedChatContext(), refuse.current && (() => refuse.current!())) : undefined,
    [running]);
  return <div ref={host} data-testid="session-password-request" />;
}
