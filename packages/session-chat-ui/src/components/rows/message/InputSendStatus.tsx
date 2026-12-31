/** @jsxImportSource solid-js */
import { Show, createEffect, createSignal, onCleanup } from 'solid-js';
import type { ChatMessage } from '@session-chat/model';
import { useChatTranslator } from '@session-chat/localization';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { vars } from '@session-chat/styles/theme.css';
import { inputSendLook } from '@session-chat/state/pending-prompt';
import { SAID_LOOK, saidMarker } from '@session-chat/state/rv-marker';
import { DELIVERY_META } from '@gugu/session-core/session-record/contract';
import { insertTurnId } from '@gugu/session-core/session-record/inserts';

export const INPUT_SEND_FAILURE_HEIGHT = 22;
/** A person's message is drawn by its render-verify marker (@@@rv-marker), so the page and the check read one field. */
function sendLook(item: ChatMessage, status: ChatMessage['sendStatus']): 'sending' | 'delivered' | 'failed' | 'awaiting-choice' | null {
  if (item.publicationFailed) return 'failed';
  if (status?.state === 'awaiting-choice') return 'awaiting-choice';
  const marker = saidMarker({ ...item, sendStatus: status });
  return marker ? SAID_LOOK[marker.state] : inputSendLook(status);
}
export const inputSendStatusHeight = (item: ChatMessage): number => item.sendStatus?.retrying || item.sendStatus?.state === 'awaiting-choice' || sendLook(item, item.sendStatus) === 'failed' ? INPUT_SEND_FAILURE_HEIGHT : 0;

/** The three dots, and where on the sending ring (r 5.5 around 7.5, 7.5) each one starts as the ring unfolds into them. */
const RECEIVE_UNFOLD_MS = 320;
const RECEIVE_DOTS = [{ x: 3, fromX: -1, fromY: 0 }, { x: 7.5, fromX: 0, fromY: -5.5 }, { x: 12, fromX: 1, fromY: 0 }];

/** The looks of a message's delivery (spec GUYI-AI/gugu-dev product-docs/behavior/agent-dm-rendering §二): on its way to
 * the host a ring beside the unchanged bubble, its reason in the tooltip; the host has it and the agent has not taken it
 * in (`receiving`) three dots, which the ring unfolds into; delivered nothing; failed one measured line with its resend. */
export function InputSendStatus(props: { item: ChatMessage; right: number; top: number }) {
  const t = useChatTranslator();
  const commands = useCommands();
  const [failureRoot, setFailureRoot] = createSignal<HTMLElement>();
  const status = () => props.item.publicationFailed
    ? { state: 'failed' as const, error: 'native_conversation_publication_denied', retryable: false, reason: undefined } : props.item.sendStatus;
  const input = () => props.item.sendStatus?.input ?? props.item.id;
  const canRetry = () => !props.item.publicationFailed && !!commands().onRetrySend && (status()?.state === 'unknown'
    ? status()?.retryable === true : status()?.retryable !== false);
  const ended = () => sendLook(props.item, status()) === 'failed';
  const manual = () => ended() && (props.item.publicationFailed || !!commands().canDiscardSend?.(input())) && !!commands().onInputSendFailureMount;
  createEffect(() => {
    const root = failureRoot(), mount = commands().onInputSendFailureMount;
    if (!root || !mount || !manual()) return;
    const cleanup = mount({ root, itemId: input(), error: status()?.error, reason: status()?.reason,
      discardable: props.item.publicationFailed ? false : undefined, retryable: canRetry() });
    if (cleanup) onCleanup(cleanup);
  });
  return <>
    <Show when={sendLook(props.item, status()) === 'sending' && status()?.state !== 'receiving'}>
      <svg width="15" height="15" viewBox="0 0 15 15" fill="none" class="gg-ring-march" role="img"
        aria-label={t('transcript.sending')} data-send-state={status()?.state}
        style={{ position: 'absolute', right: `${props.right}px`, top: `${props.top}px`, opacity: .56, color: vars.fgMuted }}>
        <title>{status()?.reason ? `${t('transcript.sending')}: ${status()?.reason}` : t('transcript.sending')}</title>
        <circle cx="7.5" cy="7.5" r="5.5" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.6 3.2" stroke-linecap="round" />
      </svg>
    </Show>
    <Show when={status()?.state === 'receiving'}>
      <svg width="15" height="15" viewBox="0 0 15 15" role="img" aria-label={t('transcript.waitingToReceive')}
        data-send-state="receiving" style={{ position: 'absolute', right: `${props.right}px`, top: `${props.top}px`, opacity: .56, color: vars.fgMuted }}>
        <circle cx="7.5" cy="7.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.6 3.2" stroke-linecap="round" class="gg-receive-ring" />
        {RECEIVE_DOTS.map((dot, index) => <circle cx={dot.x} cy="7.5" r="1.3" fill="currentColor" class="gg-receive-dot"
          style={{ '--gg-unfold-x': `${dot.fromX}px`, '--gg-unfold-y': `${dot.fromY}px`, 'animation-delay': `0ms, ${RECEIVE_UNFOLD_MS + index * 140}ms` }} />)}
      </svg>
    </Show>
    <Show when={props.item.sendStatus?.retrying || status()?.state === 'awaiting-choice'}>
      <div data-send-state={props.item.sendStatus?.retrying ? 'retrying' : 'awaiting-choice'} role="status"
        style={{ height: `${INPUT_SEND_FAILURE_HEIGHT}px`, 'text-align': 'right', 'font-size': '12px', color: vars.fgMuted }}>
        {props.item.sendStatus?.retrying ? status()?.reason : t('transcript.waitingForEngineChoice')}
        <Show when={!props.item.sendStatus?.retrying && status()?.returnable && commands().onCancelSend}>
          {(cancel) => <button type="button" data-slot="input-send-cancel" onClick={() => cancel()(input())}
            style={{ 'margin-left': '8px', color: vars.fg, cursor: 'pointer', 'text-decoration': 'underline', 'text-underline-offset': '3px' }}>{t('transcript.cancelSend')}</button>}
        </Show>
      </div>
    </Show>
    <Show when={ended()}>
      <div data-send-state={status()?.state} role="alert" title={props.item.publicationFailed ? undefined : status()?.error}
        style={{ height: `${INPUT_SEND_FAILURE_HEIGHT}px`, display: 'flex', 'align-items': 'center', 'justify-content': props.item.publicationFailed && props.item.role === 'assistant' ? 'flex-start' : 'flex-end', gap: '8px', 'font-size': '12px', color: vars.fgError }}>
        <Show when={manual()} fallback={<span style={{ overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{props.item.publicationFailed ? t('transcript.syncFailed') : t('transcript.sendFailed')}{status()?.reason ? `: ${status()?.reason}` : ''}</span>}>
          <span ref={setFailureRoot} style={{ 'max-width': '100%' }} />
        </Show>
        <Show when={!manual() && canRetry()}>
          <button type="button" onClick={() => commands().onRetrySend?.(input())}
            style={{ color: 'inherit', cursor: 'pointer', 'flex-shrink': 0 }}>{t('transcript.retrySend')}</button>
        </Show>
        {/* A message its host could not deliver (its insert, #5882) is reported as a failed turn is: the host's own words. */}
        <Show when={!props.item.publicationFailed && props.item._meta?.[DELIVERY_META] !== undefined && commands().onReportTurn}>
          {(report) => <button type="button" data-slot="input-send-report" onClick={() => report()({ turnId: insertTurnId(props.item.id),
            ...(props.item.at !== undefined ? { startedAt: props.item.at } : {}),
            summary: [t('transcript.sendFailed'), status()?.error].filter(Boolean).join(' · ') })}
            style={{ color: vars.fgMuted, cursor: 'pointer', 'flex-shrink': 0 }}>{t('transcript.reportTurn')}</button>}
        </Show>
      </div>
    </Show>
  </>;
}
