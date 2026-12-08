// The state and helpers a host reads without mounting the chat view. Importing them through the package root (`.`) also
// links the view (ChatRoot, the message rows): a bundler that splits by import edges, not by used bindings, then loads
// the whole view with the host's first screen. Nothing here may import a component.
export { hasAttachmentDeliveryHints } from './state/delivery-presentation';
export { createChatContext } from './chat-context';
export { DEFAULT_CONFIG } from './core/config';
export { shownSender } from './lib/self-identity';
export { pendingPromptLanded, pendingPromptTurn } from './state/pending-prompt';
export { sessionFileChanges } from './state/file-change-summary';
export { resolveConversationMessageReference } from './state/conversation-messages';
export { connectSession, createChatState } from './state/chat-state';
export { pinTopMode } from './state/scroll-mode';
export { collectBackgroundCommandRoster, runningBackgroundTaskIds } from './lib/background-command-roster';
export { collectSubagentRoster } from './lib/subagent-roster';
export { turnDiscardedId } from './state/flatten';
