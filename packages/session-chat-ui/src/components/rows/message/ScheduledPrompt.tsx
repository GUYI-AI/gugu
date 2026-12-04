/** @jsxImportSource solid-js */
import type { MeasureCtx, RenderCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import { useChatTranslator } from '@session-chat/localization';
import { useChatName } from '@session-chat/lib/chat-name';
import { ConversationTextBody, conversationNarrationHeight, conversationTextKey } from './ConversationNarration';
import { segmentItem } from './DeliveryCard';
import * as styles from '../semantic-disclosure.css';

const soleFacts = (item: ChatMessage) => item.role === 'user' && item.guguDelivery?.segments.length === 1
  ? item.guguDelivery.segments[0].facts : null;

/**
 * Deliveries the conversation shows as one line that opens to its text: a scheduled prompt, and the group-rules
 * notice (GUYI-AI/gugu-dev#1992), whose body is empty and whose words are the rules it carries.
 */
export const isScheduledPrompt = (item: ChatMessage): boolean => {
  const facts = soleFacts(item);
  return facts?.route === 'scheduled' || !!facts?.groupRules;
};

/** Split mixed delivery batches without attributing their other messages to a schedule. */
export function scheduledPromptParts(item: ChatMessage): ChatMessage[] {
  const segments = item.role === 'user' ? item.guguDelivery?.segments : undefined;
  if (!segments?.some(segment => segment.facts?.route === 'scheduled' || segment.facts?.groupRules)) return [];
  return segments.map((segment, index) => {
    const part = segments.length === 1 ? item : segmentItem(item, segment, index);
    const rules = segment.facts?.groupRules;
    return rules ? { ...part, text: rules.text ?? '' } : part;
  });
}

export function scheduledPromptHeight(parts: readonly ChatMessage[], ctx: MeasureCtx): number {
  return parts.reduce((total, part) => total + conversationNarrationHeight(part, ctx, !!part.text.trim()) + 12, 0);
}

export function ScheduledPrompt(props: { data: ChatMessage; anchorId: string; ctx: RenderCtx }) {
  const t = useChatTranslator();
  const chatName = useChatName();
  const facts = () => props.data.guguDelivery?.segments[0]?.facts;
  const label = () => {
    const rules = facts()?.groupRules, title = facts()?.schedule;
    if (rules) {
      // The envelope carries the chat id, not its name; an agent may sit in several groups, so the line names this one.
      const chat = facts()?.chat;
      const group = chat ? chatName(chat) : null;
      if (rules.text === null) return group ? t('transcript.groupRulesCleared', { group }) : t('transcript.groupRulesClearedUnnamed');
      return group ? t('transcript.groupRulesReceived', { group }) : t('transcript.groupRulesReceivedUnnamed');
    }
    return title ? t('transcript.scheduledTaskTitled', { title }) : t('transcript.scheduledTask');
  };
  const canExpand = () => !!props.data.text.trim();
  const expanded = () => props.ctx.viewState.isCollapsed(conversationTextKey(props.data.id));
  return <div data-scheduled-prompt={props.data.id}>
    <div class={styles.row} data-slot="semantic-disclosure" style={{ height: '44px' }}>
      <button type="button" class={styles.toggle} data-slot="collapse-header" data-collapse-id={conversationTextKey(props.data.id)}
        data-collapse-anchor={props.anchorId} aria-expanded={expanded()} aria-label={label()} />
      <span class={styles.inline}>
        <span class={styles.label}>{label()}</span>
        <svg class={styles.chevron} style={{ transform: expanded() ? 'rotate(90deg)' : undefined }} viewBox="0 0 12 12" aria-hidden="true">
          <path d="m4 2.5 3.5 3.5L4 9.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </span>
    </div>
    <ConversationTextBody data={props.data} ctx={props.ctx} canExpand={canExpand()} />
  </div>;
}
