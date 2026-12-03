# Hiding a conversation row: shared client contract

Desktop and phone use the same list, store and menu. Hiding is this device's own choice: nothing reaches the server
and nothing syncs to the account's other devices. The server has no hide, clear-history or delete-conversation
operation (gugu-supabase migration `20261203130000_drop_conversation_hide_and_clear`).

## State

`store/useLocalConversationHiding.ts` keeps each hide as view state (`lib/viewStateTable`, panel `hidden`, keyed by account):
the activity the row showed when hidden (`last_message_at`, `''` when it had none). A group's activity includes its
topics'. The panel is capped in `view-state-models.ts`, for the whole device rather than per account (the oldest hide drops
first and its row is listed again); a
conversation left or deleted takes its entry with it (`forgetConversation`).

The pure rules live in `@gugu/core/shared/ui/chatModels`:

- `conversationHideMark(chats, id)` is what a hide records.
- `liveConversationHides(chats, hides)` drops the hide of every row that now shows newer activity: the row comes back
  with its next message. A hide for a row the list does not hold yet is kept.
- `applyConversationHides(chats, hides)` sets `ChatItem.hidden` on hidden rows and on the topics of a hidden group.
- `visibleConversationRows` is the list and aggregate badge scope; `chatAttention` gives a hidden row no attention.

The store publishes `chats` with `hidden` applied. The complete directory stays: hidden rows remain addressable for
search, tabs, drafts and links, and opening a hidden row does not restore it.

## Menu

`ChatRowContextMenu` draws the right-click and long-press menus from `personalConversationMenu`; its 隐藏 item calls
`hideConversation(chat.id)` from the chat store. There is no undo notice and no delete item. Hiding preserves
membership, history, tabs and drafts; Agent archival has its own item.
