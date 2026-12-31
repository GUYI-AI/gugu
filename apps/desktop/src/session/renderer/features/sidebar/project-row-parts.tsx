import type { HTMLAttributes, ReactNode } from 'react';
import { ListRow } from '@/components/ui/ListRow';

type OneListRowProps = {
  name: ReactNode;
  preview: string;
  subtitle?: ReactNode;
  selected: boolean;
  /** `beside`: a Ctrl/Cmd-click opens it beside what the screen shows, as a conversation row does (ChatRow). */
  onOpen: (beside: boolean) => void;
} & Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'onClick' | 'onKeyDown'>;

/**
 * GUYI-AI/gugu#2548 a row of the one list that is not a conversation yet is drawn as a conversation row: the chat list's
 * own row (ListRow, as ChatRow in components/ChatListPanel.tsx composes it) with its avatar (ONE_LIST_AVATAR_PX), in the
 * list's 8px gutter (the chat list's own padding, or the tail's after it). Two lines like every conversation row, no time; `preview` '' =
 * nothing said yet (the second line stays, empty).
 */
export function OneListRow({ leading, name, preview, subtitle, selected, onOpen, ...data }: OneListRowProps & { leading: ReactNode }) {
  return (
    <ListRow
      {...data}
      role="button"
      tabIndex={0}
      selected={selected}
      onClick={(event) => onOpen(event.metaKey || event.ctrlKey)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter') onOpen(false);
      }}
      leading={leading}
      title={name}
      subtitle={subtitle ?? preview}
    />
  );
}
