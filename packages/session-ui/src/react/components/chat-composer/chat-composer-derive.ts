/**
 * Values ChatComposer (index.tsx) derives from its props and state without React in between, as plain functions so a
 * node test can pin them.
 */
import type { MessageTranslator } from '../../localization/message-provider';
import type { ComposerAgentOption } from './composer-options';

/** `{ id: option }` as the list a menu draws: each option with its id. */
export function optionItems<T extends object>(options: Record<string, T> | null | undefined): ({ id: string } & T)[] {
  return options
    ? Object.entries(options).map(([id, opt]) => ({ id, ...opt }))
    : [];
}

/** The selected agent's option and the trigger's title (a locked agent says why it cannot change). */
export function selectedAgentView(
  agentOptions: readonly ComposerAgentOption[] | null | undefined,
  selectedAgent: string | undefined,
  agentLocked: boolean | undefined,
  hideLockedAgent: boolean | undefined,
): { item: ComposerAgentOption | null; title: string | undefined } {
  const item =
    selectedAgent && agentOptions
      ? (agentOptions.find((a) => a.id === selectedAgent) ?? null)
      : null;
  const title = item
    ? agentLocked && !hideLockedAgent
      ? `${item.name}: the agent cannot be changed after a conversation starts`
      : item.name
    : undefined;
  return { item, title };
}

/** Content and the existing Send/Stop rules also determine which action owns the phone chat slot. */
export function composerSubmitState(input: {
  allowEmptySubmit?: boolean;
  hasText: boolean;
  attachmentCount: number;
  hostCanSubmit: boolean | undefined;
  hasAttachmentExtra?: boolean;
  phoneActions: boolean | undefined;
  phoneSubmitting: boolean;
  phoneCommittedText?: boolean;
  submitsWhileWorking: boolean;
  isWorking: boolean | undefined;
  /** The host gave a stop action: no stop is offered without one (Send stays). */
  stoppable: boolean;
}): { hasContent: boolean; canSubmit: boolean; showStop: boolean | undefined; showPhoneAttach: boolean } {
  const { hasText, attachmentCount, hostCanSubmit, hasAttachmentExtra, phoneActions, phoneSubmitting, phoneCommittedText, submitsWhileWorking, isWorking, stoppable } = input;
  const hasExtraContent = !!hasAttachmentExtra && hostCanSubmit === true;
  const hasContent = !!input.allowEmptySubmit || hasText || attachmentCount > 0 || hasExtraContent;
  const canSubmit = (hostCanSubmit ?? true) && (!phoneActions || (hasContent && !phoneSubmitting));
  // A host that can queue while the agent runs (phone, or desktop's onSubmitWhileWorking) swaps Stop for Send once there is
  // something to send; a host that cannot queue keeps Stop for the whole run.
  const queuesWhileWorking = !!phoneActions || submitsWhileWorking;
  const showStop = isWorking && stoppable && (!queuesWhileWorking || (!hasContent && !phoneSubmitting));
  const showPhoneAttach = !!phoneActions && !showStop && !phoneSubmitting &&
    emptyPhoneDraft(input.allowEmptySubmit, phoneCommittedText ?? hasText, attachmentCount, hasExtraContent);
  return { hasContent, canSubmit, showStop, showPhoneAttach };
}

function emptyPhoneDraft(allowEmpty: boolean | undefined, text: boolean, attachments: number, extra: boolean) {
  return !allowEmpty && !text && attachments === 0 && !extra;
}

/** The editor's placeholder: closed session, then running agent, then the host's own text. */
export function composerPlaceholder(
  input: { disabled: boolean | undefined; disabledPlaceholder: string | undefined; isWorking: boolean | undefined; placeholder: string | undefined; workingPlaceholder?: string },
  translate: MessageTranslator,
): string {
  const { disabled, disabledPlaceholder, isWorking, placeholder } = input;
  return disabled
    ? (disabledPlaceholder ?? translate('composer.sessionClosed'))
    : isWorking
      ? (input.workingPlaceholder ?? translate('composer.followUpPlaceholder'))
      : (placeholder ?? translate('composer.messagePlaceholder'));
}
