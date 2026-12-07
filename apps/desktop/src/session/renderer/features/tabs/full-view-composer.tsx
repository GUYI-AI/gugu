import { createContext } from 'react';
import { createPortal } from 'react-dom';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/**
 * @@@full-view-float — in the chat workspace's full view (the tools' page fills the card, the conversation is hidden), the
 * box along the bottom where the conversation's own composer is drawn (the same composer, moved there, ❌ a second one), and
 * the way back to the conversation. Given to the conversation's pane only; null while there is no full view. A chat block
 * hands the box on to the shell, which draws the chat (ChatSlot → the chat's `composer` part); a session's conversation
 * moves its composer layer into it.
 */
export type FullView = { box: HTMLElement; exit: () => void };
export const FullViewComposerContext = createContext<FullView | null>(null);

/**
 * The one line over the floating composer once the conversation has something the person has not seen (a reply came while
 * it was hidden): it says so and takes them back to the conversation. Drawn into the box, just above what is in it.
 */
export function FullViewReplyPill({ box, onClick }: { box: HTMLElement; onClick: () => void }) {
  const { translate } = useSessionMessages();
  return createPortal(
    <button
      type="button" data-testid="full-view-reply" onClick={onClick}
      className="pointer-events-auto absolute bottom-full left-1/2 mb-1 flex h-7 -translate-x-1/2 items-center whitespace-nowrap rounded-full border border-border bg-background px-3 text-xs text-foreground-muted hover:text-foreground"
      style={{ boxShadow: 'var(--shadow-lift)' }}
    >
      {translate('tabs.replyInConversation')}
    </button>,
    box,
  );
}
