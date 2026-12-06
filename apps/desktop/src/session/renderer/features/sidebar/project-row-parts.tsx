import type { HTMLAttributes, ReactNode } from 'react';
import { Chip } from '@/components/ui/Chip';
import { ListRow } from '@/components/ui/ListRow';
import { Avatar } from '@/components/Avatar';
import { useChatSummariesSelect } from '@/lib/chatSummariesBridge';
import { ONE_LIST_AVATAR_PX } from '@/lib/sidebarOneList';

type OneListRowProps = {
  name: string;
  /** A chip in front of the preview (the sample's 「示例」). */
  tag?: string;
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
export function OneListRow({ leading, name, tag, preview, subtitle, selected, onOpen, ...data }: OneListRowProps & { leading: ReactNode }) {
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
      subtitle={subtitle ?? (tag ? <><Chip>{tag}</Chip>{' '}{preview}</> : preview)}
    />
  );
}

/**
 * A row with no chat behind it (the sample group) wears the face a group does: the picture of the chat `faceId` names
 * when there is one, else one drawn from that id and the name. Not a new row: those pieces fed without a chat.
 */
export function OneListProjectRow({ faceId, ...row }: OneListRowProps & {
  /** Whose face: a chat id, or the row's own key while it has no chat. */
  faceId: string;
}) {
  const picture = useChatSummariesSelect((summaries) => summaries.get(faceId)?.avatar ?? null);
  return <OneListRow leading={<Avatar variant="group" name={row.name} seed={faceId} avatarUrl={picture} size={ONE_LIST_AVATAR_PX} />} {...row} />;
}
