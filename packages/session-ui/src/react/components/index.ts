export {
  ATTACHMENT_PREVIEW_TEXT_MAX_BYTES,
  ChatComposer,
  ComposerAgentSelector,
  ComposerAttachmentChip,
  ComposerModelMenu,
  modelMatchesSearch,
  resolveComposerModelPanel,
  composerModelTriggerLabel,
  composerTriggerEffort,
  PASTED_TEXT_AS_FILE_MIN_CHARS,
  attachmentPreviewKind,
  formatAttachmentSize,
  isTextPreviewableFile,
  pastedTextFile,
  readAttachmentPreviewText,
  stopReasonNotice,
} from './chat-composer';
export type {
  AttachmentPreviewKind,
  AttachmentPreviewText,
  ChatComposerProps,
  ComposerAgentSelectorProps,
  ComposerAttachment,
  ComposerAttachmentState,
  ComposerAgentOption,
  ComposerModelOption,
  ComposerModelItem,
  ComposerModelFact,
  ComposerModelUpgrade,
  ComposerEffortItem,
  ComposerEffortOption,
  ComposerPermissionModeOption,
  ComposerVoice,
  ComposerNotice,
  ComposerNoticeVariant,
  ComposerQueuedPrompt,
  ComposerQueuedPromptEdit,
  ContextUsage,
  MentionItem,
  MentionKind,
  MentionRole,
  CommandItem,
  CommandBehavior,
  ContextMentionProvider,
  PromptEditorRef,
} from './chat-composer';
export { PhoneGlyphSwap } from './chat-composer/phone-glyph-swap';
export { useToolbarOutOfRoom } from './chat-composer/use-toolbar-disclosure';
export { ComposerFastMode, type FastModeHintPlacement } from './chat-composer/composer-fast-mode';
export { ComposerThinking, type ComposerThinkingProps } from './chat-composer/composer-thinking';
/** The composer's editor alone, for a field that writes into a chat without the composer's chrome (a forward's note). */
export { PromptEditor } from './prompt-editor/prompt-editor';
export { PromptLinkResolverContext, type PromptLinkResolver, type DraftLinkName } from './prompt-editor/link-resolver';
export { inlineImageParts, withoutInlineImages } from './prompt-editor/serialize';
export { InlineImageChip } from './prompt-editor/inline-image-pill';
export { QueuedPromptsBand } from './chat-composer/queued-prompts-band';
export type {
  QueuedPromptsBandProps,
  ComposerQueuedPrompt as QueuedPromptsBandItem,
} from './chat-composer/queued-prompts-band';
export { ApprovalCard } from './chat-composer/approval-card';
export type {
  ApprovalCardProps,
  ComposerPermissionRequest,
  ComposerPermissionOption,
} from './chat-composer/approval-card';
export { ConfirmationDialog, type ConfirmationDialogProps } from './confirmation-dialog';
export { AttachmentViewerDialog, type AttachmentViewerDialogProps } from './attachment-viewer';
export { ComboboxPopover, type ComboboxPopoverProps } from './combobox-popover';
export { UpdateCard, type UpdateCardProps, type UpdateStatus } from './update-card/update-card';
export {
  MessageProvider,
  useMessages,
  type MessageTranslator,
  type MessageValues,
} from '../localization/message-provider';

export type { ComposerContextThresholds } from './chat-composer/context-threshold';

export { promptEditorShortcuts } from './prompt-editor/keyboard-shortcuts';
export { LinkPillMark } from './prompt-editor/link-pill-mark';
