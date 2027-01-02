/**
 * Session composer. The data-slot names are CSS and test contracts.
 * Keep the start and end action groups distinct. Locate primitive triggers through
 * their enclosing slots, such as composer-model, so the primitive keeps its own slot.
 * Contract tests cover both source declarations and mounted DOM.
 */
import { Button } from '@session-ui/react/primitives/button';
import { useKeyboardInsetRef } from '../../primitives/keyboard-inset';
import { ComposerToolbarButton } from './composer-toolbar-button';
import { cx } from '@session-ui/styles/utilities/cx';
import { ArrowUp, CircleAlert, Expand, Minimize, Paperclip, Phone, PhoneChatArrowUp, PhoneChatClose, PhoneChatCollapse, PhoneChatExpand, Plus, ShieldCheck, X, type IconComponent } from '../../../icons'
import { ToolbarDisclosureProvider, useToolbarDisclosure } from './use-toolbar-disclosure'
import React, { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ComboboxPopover } from '../combobox-popover';
import { PromptEditor } from '../prompt-editor/prompt-editor';
import type {
  CommandItem,
  ContextMentionProvider,
  MentionItem,
  PromptEditorRef,
  RenderMentionIcon,
} from '../prompt-editor/types';
import type { ComposerContextThresholds } from './context-threshold';
import { ContextUsageIndicator } from './context-usage-indicator';
import type { ContextUsage } from './context-usage-indicator';
import { ApprovalCard } from './approval-card';
import type { ComposerPermissionRequest } from './approval-card';
import { QueuedPromptsBand } from './queued-prompts-band';
import type { ComposerQueuedPrompt } from './queued-prompts-band';
import * as styles from './chat-composer.css';
import * as menu from '@session-ui/styles/recipes/menu.css';
import './composer-contract.css';
import { splitDroppedFiles } from './composer-drop-files';
import { useMessages } from '../../localization/message-provider';
import type { SubmitChord } from '../prompt-editor/types';

export type { MentionItem, CommandItem };
export type {
  MentionKind,
  MentionRole,
  CommandBehavior,
  ContextMentionProvider,
  PromptEditorRef,
} from '../prompt-editor/types';
export type { ContextUsage } from './context-usage-indicator';
export type { ComposerQueuedPrompt } from './queued-prompts-band';

export type {
  ComposerAgentOption,
  ComposerAttachment,
  ComposerAttachmentState,
  ComposerEffortItem,
  ComposerEffortOption,
  ComposerModelFact,
  ComposerModelItem,
  ComposerModelOption,
  ComposerModelUpgrade,
  ComposerNotice,
  ComposerNoticeVariant,
  ComposerPermissionModeOption,
} from './composer-options';
export {
  PASTED_TEXT_AS_FILE_MIN_CHARS,
  formatAttachmentSize,
  pastedTextFile,
} from './composer-attachment-file';
export { ComposerAttachmentChip } from './composer-attachment-chip';
export {
  ATTACHMENT_PREVIEW_TEXT_MAX_BYTES,
  attachmentPreviewKind,
  isTextPreviewableFile,
  readAttachmentPreviewText,
} from './composer-attachment-preview';
export type { AttachmentPreviewKind, AttachmentPreviewText } from './composer-attachment-preview';
export {
  ComposerModelMenu,
  modelMatchesSearch,
  resolveComposerModelPanel,
  composerModelTriggerLabel,
  composerTriggerEffort,
} from './composer-model-menu';
export { ComposerAgentSelector } from './composer-agent-selector';
export type { ComposerAgentSelectorProps } from './composer-agent-selector';

import type {
  ComposerAgentOption,
  ComposerAttachment,
  ComposerEffortItem,
  ComposerEffortOption,
  ComposerModelItem,
  ComposerModelOption,
  ComposerModelUpgrade,
  ComposerNotice,
  ComposerPermissionModeItem,
  ComposerPermissionModeOption,
} from './composer-options';
import { composerPlaceholder, composerSubmitState, optionItems, selectedAgentView } from './chat-composer-derive';
import { NoticeBand } from './composer-notice';
import {
  PASTED_TEXT_AS_FILE_MIN_CHARS,
  isImageFile,
  pastedTextFile,
  readImageAttachment,
} from './composer-attachment-file';
import { ComposerAttachmentStrip } from './composer-attachment-strip';
import { ComposerModelMenu, resolveComposerModelPanel, type ComposerModelMenuProps } from './composer-model-menu';
import { ComposerAgentLoading, ComposerAgentSelector } from './composer-agent-selector';
import { holdsLayout, usePreeditHold } from './composer-preedit';
import { usePhoneComposer } from './use-phone-composer';
import { usePhoneCardMotion } from './use-phone-card-motion';
import './phone-composer.css';

import { LoadingIndicator } from '../loading-indicator/LoadingIndicator';
import { ComposerMicrophone, ComposerRecordingRow, type ComposerVoice } from './composer-voice';
import { PhoneVoiceLayer, PhoneVoiceMicrophone, phoneVoiceAttributes, phoneVoiceHintKey, usePhoneVoiceHint } from './phone-voice';
import './phone-chat-draft.css';
import './desktop-draft.css';
import { PhoneEditorKey } from './phone-editor-key';
import { PhoneGlyphSwap } from './phone-glyph-swap';
import { fitPhonePermission, PhoneDraftTools } from './phone-draft-tools';
export type { ComposerVoice } from './composer-voice';

export type ComposerQueuedPromptEdit = { id: string; text: string; originalDraftText: string; pending?: boolean };

export interface ChatComposerProps {
  /** The host owns audio, credentials and draft lifetime; this package only draws controls. */
  voice?: ComposerVoice;
  /** Desktop agent editor with inline voice feedback and a separate toolbar on wrap. */
  compactDesktop?: boolean;
  editorOptions?: Pick<import('../prompt-editor/types').PromptEditorProps, 'messageChat' | 'inputTestId' | 'inputRef' | 'enterBehavior' | 'clearOnSubmit' | 'emptyHint' | 'onMentionMenuOpenChange' | 'onCommandMenuOpenChange'>;
  mobile?: boolean;
  /** Scope phone action behavior separately from a compact desktop preview. */
  phoneActions?: boolean;
  phoneInlineTools?: React.ReactNode;
  disabled?: boolean;
  isWorking?: boolean;
  stopDisabled?: boolean;
  /** False while the session is still starting up. Blocks Send/Enter but keeps the editor typeable. */
  canSubmit?: boolean;
  /** Creation pages may submit just the profile even before a first message exists. */
  allowEmptySubmit?: boolean;
  /** Hide the submit/stop control for draft-only composer surfaces. */
  showSubmitButton?: boolean;
  /** Only replaces idle Send in an empty, established conversation. */
  voiceCall?: { label: string; disabled: boolean; start: () => void } | null;
  /** Override the idle editor placeholder. Disabled/working placeholders still take precedence. */
  placeholder?: string;
  /** A session can start before there is a turn to follow up on. */
  workingPlaceholder?: string;
  /** Override the disabled editor placeholder for setup/empty states. */
  disabledPlaceholder?: string;

  agentOptions?: ComposerAgentOption[] | null;
  /** 智能体名单(或这一框选中的那一家)还在路上:选择器的位置画占位(ComposerAgentLoading),❌ 先画「智能体」再换成名字。 */
  agentOptionsLoading?: boolean;
  /**
   * What the agent and model controls read the last time: words and marks drawn where their placeholders would be while
   * `agentOptionsLoading` / `modelUnknown`. Nothing is chosen or sent from it.
   */
  lastShown?: { agent: { name: string; icon?: ReactNode }; model?: { name: string; icon?: ReactNode; effort?: string } };
  selectedAgent?: string;
  onAgentChange?: (agentId: string) => void;
  /** The host handles an agent row's action, such as installing it. */
  onAgentAction?: (agentId: string) => void;
  /** Once a prompt is sent, ACP locks the agent and the trigger becomes a disabled icon. */
  agentLocked?: boolean;
  /** The conversation header already identifies an agent that cannot be changed. */
  hideLockedAgent?: boolean;

  modelOptions?: Record<string, ComposerModelOption> | null;
  selectedModel?: string;
  /** The model options are not read yet: the model trigger holds the name's place (see ComposerModelMenu). */
  modelUnknown?: boolean;
  /** `effortPicked`: the person picked `effortId` themselves while switching (gugu-dev#1579), not carried over. */
  onModelChange?: (modelId: string, effortId?: string, effortPicked?: boolean, enableFast?: true) => void;
  effortOptionsForModel?: (modelId: string) => Record<string, ComposerEffortOption> | null;
  /** 宿主要把模型面板打开:每变一次开一次(见 `ComposerModelMenu.openRequest`)。 */
  modelMenuOpenRequest?: number;
  effortMenuOpenRequest?: number;
  /** 宿主要把权限档菜单打开:每变一次开一次(#1878「这个模型不支持 Auto」那一行上的按钮)。 */
  permissionMenuOpenRequest?: number;
  registerModelMenuCommand?: ComposerModelMenuProps['registerOpenCommand'];
  /** Failure/recovery copy stays inside the model setting; other settings remain usable. */
  modelSettingNotice?: string | null;
  /** A passing fact shown inside the open model menu only; unlike `modelSettingNotice` it does not replace the trigger. */
  modelMenuNotice?: string;
  onModelMenuOpen?: () => void;
  modelCatalogRetry?: ComposerModelMenuProps['catalogRetry'];
  /** 模型面板底部「管理模型」—— 宿主打开设置里的「模型」那一页(#7056)。不给 = 不画。 */
  onManageModels?: () => void;
  manageModelsNotice?: string;
  /** 模型面板底部「升级解锁更多模型」(免费档才有,见 `ComposerModelUpgrade`)。 */
  modelUpgrade?: ComposerModelUpgrade | null;
  onModelUpgrade?: () => void;

  effortOptions?: Record<string, ComposerEffortOption> | null;
  selectedEffort?: string;
  onEffortChange?: (effortId: string) => void;
  /** The agent's automatic level, displayed in the Default row. */
  defaultEffort?: string;
  /** The level the person picked by hand; only it follows a model switch (see `ComposerModelMenu`). */
  pickedEffort?: string;
  /** Undefined hides Fast; supported hosts own the accepted per-session value. */
  fastMode?: boolean;
  onFastModeChange?: (enabled: boolean) => void;
  renderFastModeHint?: import('./composer-fast-mode').RenderFastModeHint;

  permissionModeOptions?: Record<string, ComposerPermissionModeOption> | null;
  selectedPermissionMode?: string;
  // Read-only label while a detached session's known tier cannot yet be matched to a native option.
  detachedPermissionLabel?: Pick<ComposerPermissionModeOption, 'name' | 'destructive'>;
  onPermissionModeChange?: (modeId: string) => void;
  /** A setting the host keeps below the permission modes, in their menu; not one of the modes. */
  permissionMenuFooter?: React.ReactNode;
  /** Extra control(s) appended to the toolbar-left row, after the permission selector. */
  toolbarExtra?: React.ReactNode;
  /** Move the existing harness and model menus together, keeping one trigger per menu. */
  renderSelectors?: (controls: {
    agent: ReactNode;
    model: ReactNode;
    permission: ReactNode;
    usage: ReactNode;
    ring: ReactNode;
  }) => ReactNode;
  /** The host combines conversation and draft actions in a single row below the phone editor. */
  phoneChatActions?: (header: React.ReactNode) => React.ReactNode;
  /** Host-owned recipient information immediately before the send action. */
  beforeSubmit?: React.ReactNode;
  /** Render the existing model control in a host-owned phone navigation row. */
  renderPhoneHeader?: (modelControl: React.ReactNode) => React.ReactNode;

  onSubmit: (text: string, source?: SubmitChord | 'client-command-menu') => void | Promise<void>;
  /** Called whenever the editor serialized plain text changes. */
  onInputChange?: (text: string) => void;
  /** Called after a mention node is inserted. Raw insertText entries do not trigger this. */
  onMentionInsert?: (item: MentionItem) => void;
  /** Handles sends while working. `chord`: Enter, or Mod+Enter for the host's other way. Omission blocks the send. */
  onSubmitWhileWorking?: (text: string, chord: SubmitChord) => void | Promise<void>;
  onStop?: () => void;
  onAttach?: () => void;
  /** Toolbar context usage. Null shows an empty ring for an existing session; omission hides it. */
  contextUsage?: ContextUsage | null;
  contextThresholds?: ComposerContextThresholds;

  /** The host's attachment list. The composer adds dropped images unless the host owns image handling. */
  attachments?: ComposerAttachment[];
  /** Host-owned context attachments, displayed beside the regular attachment strip. */
  attachmentExtra?: React.ReactNode;
  /** Automatic-send waiting hint, displayed beside the attachment chips. */
  attachmentStatus?: string;
  onAttachmentsChange?: (next: ComposerAttachment[]) => void;
  /** Lets the host handle pasted and dropped images instead of the data-URL path. */
  onImageFilesDropped?: (files: File[], source?: 'paste' | 'drop') => void;
  /** Places images at their draft markers. Phone capsules retain their photo tiles. */
  inlineImages?: boolean;
  /** Given: each attachment chip has a 「只读」 toggle (off by default); read-only is decided when the message is sent. */
  onAttachmentReadOnlyChange?: (id: string) => void;
  /** Hands ordinary files to the host for filesystem path mentions. */
  onFilesDropped?: (files: File[]) => void;
  /** False: a long paste stays words, for an agent that opens no file. */
  longPasteAsFile?: boolean;
  /** Receives directory files and matching entries for remote transfer. Otherwise directories go to onFilesDropped. */
  onDirectoriesDropped?: (files: File[], entries: FileSystemDirectoryEntry[]) => void;

  /** Custom MIME types the host handles before ProseMirror can insert text. */
  dataDropTypes?: readonly string[];
  /** Accepts the complete drag payload when its MIME type is claimed by dataDropTypes. */
  onDataDropped?: (dataTransfer: DataTransfer) => void;

  /** Forwards the editor's imperative API, including mention insertion. */
  editorApiRef?: React.Ref<PromptEditorRef>;

  /** Opens the preview for a chip with viewable content. */
  onViewAttachment?: (att: ComposerAttachment, cell: HTMLElement) => void;
  /** 点了失败 chip 上的「重试」(只对 `retryable` 的 chip 出现)。 */
  onRetryAttachment?: (id: string) => void;

  /** Typed mention provider, preferred when both suggestion APIs are supplied. */
  mentionProvider?: ContextMentionProvider;
  /** Optional host renderer for inline mention pill icons. */
  renderMentionIcon?: RenderMentionIcon;
  /** Legacy: async callback returning @ mention suggestions for the given query. */
  queryMentions?: (query: string) => Promise<MentionItem[]>;
  /** Sent prompts, oldest first, read at each recall keypress. Omission leaves arrow keys to the caret. */
  getPromptHistory?: () => readonly string[];
  /** Async callback returning / command suggestions for the given query. */
  queryCommands?: import('../prompt-editor/types').PromptEditorProps['queryCommands'];
  /** Called when a / command with behavior='execute' is selected. */
  onCommand?: (item: CommandItem) => void;
  /** What the draft is attached to (a quote), right above the input: the messages that wait stand above it. */
  above?: React.ReactNode;
  /** Session-state notice shown flush above the input (e.g. ACP stop reasons). */
  notice?: ComposerNotice | null;
  /** A pending agent request: drawn as an approval card in the composer's place (the input is hidden meanwhile). */
  permissionRequest?: ComposerPermissionRequest | null;
  /** A host's own request card, drawn in the composer's place like an approval (the input is hidden meanwhile). */
  takeover?: React.ReactNode;
  /** Pending requests including this one; the phone shows the count. */
  permissionQueueCount?: number;
  /** The chosen option, with the words sent along a refusal. A returned promise keeps the card busy until it settles. */
  onResolvePermission?: (optionId: string, note?: string) => void | Promise<unknown>;
  /** Names the agent in the approval card's note placeholder. */
  agentName?: string;

  /** Prompts accepted while the agent is busy and waiting to be sent. */
  queuedPrompts?: ComposerQueuedPrompt[];
  /** 排队条里那行字**显示**成什么(@ 提及显示成名字而不是地址)。缺席就按原文显示。 */
  renderQueuedPromptText?: (text: string) => React.ReactNode;
  onEditQueuedPrompt?: (id: string, text: string) => void;
  /** Controlled runtime reservation; omission keeps the component's local queue editor. */
  queuedPromptEdit?: ComposerQueuedPromptEdit | null;
  onBeginEditQueuedPrompt?: (id: string, originalDraftText?: string) => void;
  onChangeQueuedPromptEdit?: (text: string) => void;
  onFinishQueuedPromptEdit?: (text: string | null) => void;
  onDeleteQueuedPrompt?: (id: string) => void;
  onReorderQueuedPrompts?: (ids: string[]) => void;
  onSendQueuedPromptNow?: (id: string) => void;
  /** Styles the composer for a new task and permits a leading input label. */
  tone?: 'task';
  leading?: React.ReactNode;
  /** Host-owned context chips inside the input, without replacing the mounted editor. */
  inputHeader?: React.ReactNode;
  className?: string;
}


type ComposerInteraction = ReturnType<typeof useComposerInteraction>;
type EditorRef = React.RefObject<PromptEditorRef | null>;
type ComposerRootRef = React.RefObject<HTMLDivElement | null>;
type ComposerPhoneEditor = ReturnType<typeof usePhoneComposer>;
type ComposerQueueEditing = ReturnType<typeof useComposerQueueEditing>;
type ComposerAttachments = ReturnType<typeof useComposerAttachments>;
type Translate = ReturnType<typeof useMessages>['translate'];

export function ChatComposer(props: ChatComposerProps) {
  const { translate } = useMessages();
  const interaction = useComposerInteraction(props);
  return renderComposer(props, interaction, translate);
}

function useComposerInteraction(props: ChatComposerProps) {
  const {
    mobile = false, phoneActions = mobile, disabled = false, isWorking = false,
    canSubmit: hostCanSubmit, onSubmitWhileWorking, onStop, attachments = [],
    inlineImages: inlineImagesWanted = false, queuedPrompts = [], notice, editorApiRef,
    onFilesDropped, longPasteAsFile = true, onDataDropped, dataDropTypes,
  } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const insetRef = useKeyboardInsetRef(rootRef); // the expanded editor ends at the keyboard (phone-chat-draft.css)
  const phoneCapsule = mobile && phoneActions;
  const signedPhoneDraft = !!(props.phoneChatActions || props.phoneInlineTools);
  const editorRef = useRef<PromptEditorRef | null>(null);
  usePreeditHold(rootRef);
  const phoneEditor = usePhoneComposer(phoneCapsule, rootRef, signedPhoneDraft, editorRef, attachments.length > 0 || !!props.attachmentExtra);
  usePhoneCardMotion(phoneCapsule && signedPhoneDraft, rootRef);
  const inlineImages = inlineImagesWanted && !phoneCapsule;
  const inputRef = useRef<HTMLElement | null>(null);
  const [hasText, setHasText] = useState(false);
  const [phoneSubmitting, setPhoneSubmitting] = useState(false);
  const phoneSubmittingRef = useRef(false);
  const stopPointer = useRef<number | null>(null);
  // 底排放不下时按档把标签收成图标(渐进披露),见 use-toolbar-disclosure.ts
  const toolbarDisclosure = useToolbarDisclosure();
  const [dragActive, setDragActive] = useState(false);
  const queue = useComposerQueueEditing(props, editorRef, queuedPrompts);
  const retainedNotice = useRetainedComposerNotice(notice);
  const files = useComposerAttachments(props, editorRef, attachments, inlineImages, queue.queueEdit);
  const waitingForVoice = props.voice?.pending && !props.voice.recording;
  const compactDesktop = !mobile && !!props.compactDesktop;
  useDesktopWrap(rootRef, compactDesktop);
  const phoneVoice = (phoneCapsule && signedPhoneDraft) || compactDesktop ? props.voice : undefined;
  const voiceHint = usePhoneVoiceHint(phoneVoice);
  const { hasContent, canSubmit, showStop, showPhoneAttach } = composerSubmitState({ allowEmptySubmit: props.allowEmptySubmit, hasText, attachmentCount: attachments.length, hostCanSubmit, hasAttachmentExtra: !!props.attachmentExtra,
    phoneActions, phoneSubmitting, phoneCommittedText: phoneEditor.hasText, submitsWhileWorking: !!onSubmitWhileWorking, isWorking, stoppable: !!onStop });
  const handleSubmit = (text: string, chord: SubmitChord = 'enter') => submitComposerText(text, chord, props, {
    disabled, mobile, phoneActions, isWorking, canSubmit, attachmentCount: attachments.length, rootRef,
    phoneSubmittingRef, setPhoneSubmitting, phoneEditor, queue,
  });
  const handlePastedText = (text: string) => handleComposerTextPaste(text, disabled, longPasteAsFile ? onFilesDropped : undefined);
  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => pasteComposerFiles(event, props, attachments);


  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!dragActive) setDragActive(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    // Only clear when leaving the root element itself (not a child).
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragActive(false);
  };
  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (claimComposerDataDrop(event, onDataDropped, dataDropTypes)) return;
    dropComposerFiles(event, props, attachments, inlineImages, files.dropPointRef);
  };
  const receiveEditor = React.useCallback((handle: PromptEditorRef | null) => {
    editorRef.current = handle;
    if (typeof editorApiRef === 'function') editorApiRef(handle);
    else if (editorApiRef) (editorApiRef as React.MutableRefObject<PromptEditorRef | null>).current = handle;
  }, [editorApiRef]);

  const hostInputRef = props.editorOptions?.inputRef;
  const receiveInput = React.useCallback((input: HTMLElement | null) => { inputRef.current = input; hostInputRef?.(input); }, [hostInputRef]);

  return {
    compactDesktop, phoneVoice, voiceHint, mobile, phoneActions, phoneCapsule, signedPhoneDraft, phoneEditor, rootRef, insetRef, editorRef, inputRef, receiveInput, disabled, isWorking, inlineImages,
    stopPointer, toolbarDisclosure, dragActive, queuedPrompts, queue, retainedNotice, files,
    emptyForCall: !hasContent && !props.attachmentExtra && !phoneEditor.hasText && !phoneSubmitting && !isWorking,
    canSubmit, showStop, showPhoneAttach: !props.phoneInlineTools && !waitingForVoice && showPhoneAttach, handleSubmit, handlePastedText, handlePaste, handleDragOver, handleDragLeave,
    handleDrop, receiveEditor, setHasText,
  };
}

function useComposerQueueEditing(props: ChatComposerProps, editorRef: EditorRef, queuedPrompts: ComposerQueuedPrompt[]) {
  const {
    queuedPromptEdit, onBeginEditQueuedPrompt, onChangeQueuedPromptEdit, onFinishQueuedPromptEdit,
    onEditQueuedPrompt,
  } = props;
  const [localQueueEdit, setLocalQueueEdit] = useState<ComposerQueuedPromptEdit | null>(null);
  const queueEdit = queuedPromptEdit === undefined ? localQueueEdit : queuedPromptEdit;
  const previousEdit = useRef<ComposerQueuedPromptEdit | null>(null);
  if (localQueueEdit && !queuedPrompts.some((prompt) => prompt.id === localQueueEdit.id)) setLocalQueueEdit(null);

  useQueueEditDraft(editorRef, queueEdit, previousEdit);

  const beginQueueEdit = (id: string, text: string) => {
    if (queueEdit) return;
    if (onBeginEditQueuedPrompt) { onBeginEditQueuedPrompt(id, editorRef.current?.getText() ?? ''); return; }
    setLocalQueueEdit({ id, text, originalDraftText: editorRef.current?.getText() ?? '' });
  };
  const changeQueueEdit = (text: string) => {
    if (queuedPromptEdit !== undefined) onChangeQueuedPromptEdit?.(text);
    else setLocalQueueEdit((edit) => edit ? { ...edit, text } : null);
  };
  const finishQueueEdit = (text: string | null) => {
    if (!canFinishQueueEdit(queueEdit, text)) return;
    if (queuedPromptEdit !== undefined) { onFinishQueuedPromptEdit?.(text); return; }
    if (text !== null) onEditQueuedPrompt?.(queueEdit.id, text);
    setLocalQueueEdit(null);
  };
  return { queueEdit, beginQueueEdit, changeQueueEdit, finishQueueEdit };
}

function canFinishQueueEdit(
  edit: ComposerQueuedPromptEdit | null, text: string | null,
): edit is ComposerQueuedPromptEdit {
  return Boolean(edit && !edit.pending && (text === null || text.trim()));
}

function useQueueEditDraft(editorRef: EditorRef, queueEdit: ComposerQueuedPromptEdit | null,
  previousEdit: React.RefObject<ComposerQueuedPromptEdit | null>,
) {
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (queueEdit) {
      const opening = previousEdit.current?.id !== queueEdit.id;
      previousEdit.current = queueEdit;
      if (editor.getText() !== queueEdit.text) editor.setText(queueEdit.text);
      if (opening) editor.focus();
    } else if (previousEdit.current) {
      const original = previousEdit.current.originalDraftText;
      previousEdit.current = null;
      editor.setText(original);
      editor.focus();
    }
  }, [queueEdit]);
}

function useRetainedComposerNotice(notice: ChatComposerProps['notice']) {
  // Retain the last notice so its content stays rendered while the band
  // collapses out, letting the exit transition play before unmount.
  const [retainedNotice, setRetainedNotice] = useState<ComposerNotice | null>(notice ?? null);
  useEffect(() => {
    if (notice) setRetainedNotice(notice);
  }, [notice]);
  return retainedNotice;
}

function useComposerAttachments(
  props: ChatComposerProps,
  editorRef: EditorRef,
  attachments: ComposerAttachment[],
  inlineImages: boolean,
  queueEdit: ComposerQueuedPromptEdit | null,
) {
  const { onAttachmentsChange, onViewAttachment } = props;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  // ── Inline images ───────────────────────────────────────────────────────────
  // The host's attachment list stays the one ledger; the editor shows each image at its place. A new image goes where
  // the caret is (or where it was dropped); one the host no longer holds leaves the text.
  const dropPointRef = useRef<{ left: number; top: number } | null>(null);
  const inlineImageItems = () => attachmentsRef.current.filter((att) => att.kind === 'image').map((att) => ({ id: att.id, src: att.previewUrl ?? null, name: att.name }));
  useSyncComposerInlineImages(editorRef, attachments, inlineImages, queueEdit, inlineImageItems, dropPointRef);
  // A draft written back with picture markers is matched against the list rendered in the same commit. A returned
  // send hands its pictures to the host and writes their markers in one turn, before the host's new list renders here.
  // Only the request is a dependency: inlineImageItems reads attachmentsRef, which this render has already brought up
  // to date, and a new list alone is the sync effect's job.
  const [writtenBack, setWrittenBack] = useState(0);
  useLayoutEffect(() => {
    if (writtenBack) editorRef.current?.updateInlineImages(inlineImageItems());
  }, [writtenBack]);
  const matchWrittenBack = () => setWrittenBack((count) => count + 1);
  const removeInlineImages = (ids: string[]) => {
    const kept = attachments.filter((attachment) => !ids.includes(attachment.id));
    if (kept.length !== attachments.length) onAttachmentsChange?.(kept);
  };
  const viewInlineImage = (id: string, cell: HTMLElement) => {
    const att = attachments.find((item) => item.id === id);
    if (att) onViewAttachment?.(att, cell);
  };
  // A failed upload keeps its chip on the strip too: that is where its reason and Retry are.
  const stripAttachments = inlineImages ? attachments.filter((att) => att.kind !== 'image' || att.state === 'error') : attachments;
  const removeAttachment = (id: string) => removeInlineImages([id]);

  return { dropPointRef, inlineImageItems, matchWrittenBack, removeInlineImages, viewInlineImage, stripAttachments, removeAttachment };
}

function useSyncComposerInlineImages(
  editorRef: EditorRef,
  attachments: ComposerAttachment[],
  inlineImages: boolean,
  queueEdit: ComposerQueuedPromptEdit | null,
  inlineImageItems: () => import('../prompt-editor/types').InlineImageItem[],
  dropPointRef: React.RefObject<{ left: number; top: number } | null>,
) {
  // The editor is an outside object that event handlers change synchronously: matching it against a rendered list has
  // to finish in the same task as the commit, with no gap a handler could land in.
  useLayoutEffect(() => {
    const editor = editorRef.current;
    // A queued prompt being edited borrows this editor; the draft's pictures stay out of it.
    if (!inlineImages || !editor || queueEdit) return;
    const images = inlineImageItems();
    editor.updateInlineImages(images);
    const placed = new Set(editor.inlineImageIds());
    const fresh = images.filter((image) => !placed.has(image.id));
    const at = dropPointRef.current ?? undefined;
    dropPointRef.current = null;
    if (fresh.length) return editor.insertInlineImages(fresh, at);
  }, [attachments, inlineImages, queueEdit]);
}

type ComposerSubmission = {
  disabled: boolean;
  mobile: boolean;
  phoneActions: boolean;
  isWorking: boolean;
  canSubmit: boolean;
  attachmentCount: number;
  rootRef: ComposerRootRef;
  phoneSubmittingRef: React.RefObject<boolean>;
  setPhoneSubmitting(value: boolean): void;
  phoneEditor: ComposerPhoneEditor;
  queue: ComposerQueueEditing;
};

function desktopVoiceActive(props: ChatComposerProps, mobile: boolean) {
  return props.compactDesktop && !mobile && props.voice?.phase;
}

async function submitComposerText(text: string, chord: SubmitChord, props: ChatComposerProps, state: ComposerSubmission) {
  const {
    onSubmit, onSubmitWhileWorking, canSubmit: hostCanSubmit,
  } = props;
  const {
    disabled, mobile, phoneActions, isWorking, canSubmit, attachmentCount, phoneSubmittingRef,
    queue,
  } = state;
  const { queueEdit, finishQueueEdit } = queue;
  if (desktopVoiceActive(props, mobile)) return;
  if (queueEdit) { finishQueueEdit(text); return; }
  if (phoneActions && (phoneSubmittingRef.current || disabled || !canSubmit)) return;
  // Attachment-only sends are valid for both images and ordinary files.
  if (!text.trim() && attachmentCount === 0 && hostCanSubmit !== true) return;
  // While the agent is actively working, route to the host's conflict handler
  // (for example, enqueueing or interrupting the turn) instead of submitting.
  if (isWorking && !onSubmitWhileWorking) return;
  if (!isWorking && (disabled || !canSubmit)) return;
  const submit = isWorking ? (value: string) => onSubmitWhileWorking!(value, chord) : onSubmit;
  if (!mobile || (!phoneActions && isWorking)) { submit(text); return; }
  return submitComposerFromPhone(text, submit, state);
}

async function submitComposerFromPhone(text: string, submit: ChatComposerProps['onSubmit'], state: ComposerSubmission) {
  const {
    phoneActions, phoneSubmittingRef, setPhoneSubmitting, phoneEditor, rootRef,
  } = state;
  // Keep Send in place until the host has durably accepted this input.
  // A second tap during that commit must never become a Stop action.
  if (phoneActions) { phoneSubmittingRef.current = true; setPhoneSubmitting(true); }
  try {
    const committed = submit(text);
    phoneEditor.collapse();
    // Settle focus synchronously; a deferred refocus reopens the keyboard.
    const active = rootRef.current?.ownerDocument.activeElement;
    if (active instanceof HTMLElement && rootRef.current?.contains(active)) active.blur();
    if (phoneActions) await committed;
  } finally {
    if (phoneActions) { phoneSubmittingRef.current = false; setPhoneSubmitting(false); }
  }
}

// Oversized pasted text uses the host's file path. With no handler, let the editor paste it normally.
function handleComposerTextPaste(text: string, disabled: boolean, onFilesDropped: ChatComposerProps['onFilesDropped']) {
  if (disabled || !onFilesDropped || text.length < PASTED_TEXT_AS_FILE_MIN_CHARS) return false;
  onFilesDropped([pastedTextFile(text)]);
  return true;
}

function pasteComposerFiles(e: React.ClipboardEvent<HTMLDivElement>, props: ChatComposerProps, attachments: ComposerAttachment[]) {
  const { disabled, onFilesDropped } = props;
  if (disabled) return;
  const images: File[] = [], files: File[] = [];
  for (const item of Array.from(e.clipboardData.items)) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file) (isImageFile(file, item.type || file.type) ? images : files).push(file);
  }
  if (images.length === 0 && files.length === 0) return;
  if (!e.clipboardData.types.some((type) => type.startsWith('text/'))) e.preventDefault();
  acceptComposerImages(props, attachments, images, 'paste');
  onFilesDropped?.(files);
}

function acceptComposerImages(props: ChatComposerProps, attachments: ComposerAttachment[], images: File[], source: 'paste' | 'drop') {
  const { onImageFilesDropped, onAttachmentsChange } = props;
  if (onImageFilesDropped) onImageFilesDropped(images, source);
  else if (onAttachmentsChange) {
    void Promise.all(images.map(readImageAttachment)).then(next => onAttachmentsChange([...attachments, ...next]));
  }
}

function claimComposerDataDrop(
  e: React.DragEvent<HTMLDivElement>,
  onDataDropped: ChatComposerProps['onDataDropped'],
  dataDropTypes: ChatComposerProps['dataDropTypes'],
) {
  // 应用内部的拖拽先认领:它带的是自定义 MIME,`dataTransfer.files` 是空的,
  // 走下面那条文件通道等于当场丢掉。
  if (
    onDataDropped &&
    dataDropTypes?.some((type) => e.dataTransfer.types.includes(type))
  ) {
    onDataDropped(e.dataTransfer);
    return true;
  }
  return false;
}

function dropComposerFiles(
  e: React.DragEvent<HTMLDivElement>, props: ChatComposerProps,
  attachments: ComposerAttachment[], inlineImages: boolean, dropPointRef: ComposerAttachments['dropPointRef'],
) {
  const { onDirectoriesDropped, onFilesDropped } = props;
  const split = splitDroppedFiles(e.dataTransfer);
  const files = onDirectoriesDropped ? split.files : [...split.files, ...split.directories];
  const imageFiles: File[] = [], nonImageFiles: File[] = [];
  for (const file of files) (isImageFile(file) ? imageFiles : nonImageFiles).push(file);
  if (imageFiles.length > 0) {
    if (inlineImages) dropPointRef.current = { left: e.clientX, top: e.clientY };
    acceptComposerImages(props, attachments, imageFiles, 'drop');
  }
  if (split.directories.length > 0) onDirectoriesDropped?.(split.directories, split.directoryEntries);
  // 只有文件夹时 nonImageFiles 为空 —— 文件通道对空载荷保持沉默,❌ 不发空数组。
  if (nonImageFiles.length > 0) onFilesDropped?.(nonImageFiles);
}

function composerMenuValues(props: ChatComposerProps) {
  const {
    modelOptions, agentOptions, selectedAgent, agentLocked = false, hideLockedAgent = false,
    effortOptions, modelCatalogRetry, modelMenuNotice, modelSettingNotice, contextThresholds,
    contextUsage, selectedModel, modelUnknown,
  } = props;

  const modelItems: ComposerModelItem[] = optionItems(modelOptions);
  const { item: selectedAgentItem, title: selectedAgentTitle } = selectedAgentView(agentOptions, selectedAgent, agentLocked, hideLockedAgent);

  const effortItems: ComposerEffortItem[] = optionItems(effortOptions);

  // 面板的开合与「模型」行的归属只在这里决定一次 —— 判断长在 JSX 条件里就没法被判假,
  // 见 `resolveComposerModelPanel` 的注释(owner 2026-08-26「只有推理强度,反而没有模型」)。
  const modelPanel = resolveComposerModelPanel({
    modelCount: modelItems.length,
    effortCount: effortItems.length,
    notice: Boolean(modelMenuNotice || modelSettingNotice || modelCatalogRetry),
  });
  const findContextThreshold: ComposerContextThresholds = (model, window) =>
    contextThresholds?.(model, window ?? (model === selectedModel ? contextUsage?.size : undefined));
  const features = selectedModel ? modelOptions?.[selectedModel]?.modelFeatures : undefined;
  const currentContextThreshold = selectedModel && !modelUnknown
    ? findContextThreshold(selectedModel, features?.contextWindowSize)
    : undefined;
  return {
    modelItems, selectedAgentItem, selectedAgentTitle, effortItems, modelPanel, findContextThreshold, currentContextThreshold,
  };
}

function renderComposerModel(
  props: ChatComposerProps, state: ComposerInteraction, menus: ReturnType<typeof composerMenuValues>,
) {
  const {
    selectedModel, modelUnknown, onModelChange, effortOptionsForModel, modelMenuOpenRequest, effortMenuOpenRequest,
    registerModelMenuCommand, modelSettingNotice, modelMenuNotice, onModelMenuOpen, modelCatalogRetry,
    onManageModels, manageModelsNotice, modelUpgrade, onModelUpgrade, selectedEffort, onEffortChange,
    defaultEffort, pickedEffort, fastMode, onFastModeChange, renderFastModeHint,
  } = props;
  const {
    mobile, disabled, phoneActions,
  } = state;
  const {
    modelPanel, selectedAgentTitle, modelItems, findContextThreshold, effortItems,
  } = menus;
  return (
    <ComposerModelMenu
      panel={modelPanel}
      disabled={disabled}
      triggerTitle={selectedAgentTitle}
      modelItems={modelItems}
      selectedModel={selectedModel}
      modelUnknown={modelUnknown}
      lastShown={props.lastShown?.model}
      onModelChange={onModelChange}
      effortOptionsForModel={effortOptionsForModel}
      openRequest={modelMenuOpenRequest}
      openEffortRequest={effortMenuOpenRequest}
      registerOpenCommand={mobile ? undefined : registerModelMenuCommand}
      settingNotice={modelSettingNotice}
      menuNotice={modelMenuNotice}
      onOpen={onModelMenuOpen}
      catalogRetry={modelCatalogRetry}
      onManageModels={onManageModels}
      manageModelsNotice={manageModelsNotice}
      modelUpgrade={modelUpgrade}
      onModelUpgrade={onModelUpgrade}
      contextThresholds={findContextThreshold}
      effortItems={effortItems}
      selectedEffort={selectedEffort}
      onEffortChange={onEffortChange}
      defaultEffort={defaultEffort}
      pickedEffort={pickedEffort}
      fastMode={fastMode}
      onFastModeChange={onFastModeChange}
      renderFastModeHint={phoneActions ? undefined : renderFastModeHint}
      phoneActions={phoneActions}
    />
  );
}

function renderComposerPromptEditor(props: ChatComposerProps, state: ComposerInteraction, translate: Translate) {
  const {
    editorOptions, disabledPlaceholder, placeholder, onInputChange, onDataDropped, dataDropTypes,
    onSubmitWhileWorking, onMentionInsert, mentionProvider, renderMentionIcon, queryMentions,
    queryCommands, onCommand, getPromptHistory,
  } = props;
  const {
    canSubmit, disabled, isWorking, inlineImages, receiveEditor, receiveInput,
    handlePastedText, handleSubmit, phoneCapsule, rootRef,
  } = state;
  const { queueEdit } = state.queue;
  const { viewInlineImage, removeInlineImages } = state.files;
  const shouldHandleSubmitAttempt = !disabled && !queueEdit?.pending && (queueEdit ? true : isWorking ? !!onSubmitWhileWorking : canSubmit);
  const resolvedPlaceholder = composerPlaceholder({ disabled, disabledPlaceholder, isWorking, placeholder, workingPlaceholder: props.workingPlaceholder }, translate);
  return (
    <PromptEditor
      {...editorOptions}
      ref={receiveEditor}
      inputRef={receiveInput}
      placeholder={resolvedPlaceholder}
      emptyHint={state.voiceHint ? translate(phoneVoiceHintKey(state.voiceHint)) : editorOptions?.emptyHint}
      disabled={disabled || !!queueEdit?.pending}
      onChange={(text) => applyComposerInputChange(text, state, onInputChange)}
      onPasteText={queueEdit ? undefined : handlePastedText}
      clearOnSubmit={queueEdit ? false : (editorOptions?.clearOnSubmit ?? true)}
      hostDropTypes={onDataDropped ? dataDropTypes : undefined}
      onSubmit={shouldHandleSubmitAttempt ? handleSubmit : undefined}
      onMentionInsert={onMentionInsert}
      // On a phone the menus sit right over the composer, as wide as it, never under the keyboard or its own row.
      menuAnchorRef={phoneCapsule ? rootRef : undefined}
      mentionProvider={mentionProvider}
      renderMentionIcon={renderMentionIcon}
      queryMentions={queryMentions}
      queryCommands={queryCommands}
      onCommand={item => {
        if (item.kind === 'client-command' && item.token) {
          if (!disabled && !queueEdit) void props.onSubmit(item.token, 'client-command-menu');
        } else onCommand?.(item);
      }}
      getPromptHistory={queueEdit ? undefined : getPromptHistory}
      onViewInlineImage={inlineImages ? viewInlineImage : undefined}
      onInlineImagesRemoved={inlineImages ? removeInlineImages : undefined}
    />
  );
}

function applyComposerInputChange(
  text: string, state: ComposerInteraction, onInputChange: ChatComposerProps['onInputChange'],
): void {
  const { inlineImages, setHasText } = state;
  const { queueEdit, changeQueueEdit } = state.queue;
  const { matchWrittenBack } = state.files;
  setHasText(!!text.trim());
  (queueEdit ? changeQueueEdit : onInputChange)?.(text);
  // A draft written back into the editor (its markers) gets its thumbnails, or loses pictures no longer held.
  if (inlineImages && !queueEdit && text.includes('(gugu-attachment:')) {
    matchWrittenBack();
  }
}

function renderComposerQueueBand(props: ChatComposerProps, state: ComposerInteraction) {
  const {
    onEditQueuedPrompt, onBeginEditQueuedPrompt, onDeleteQueuedPrompt, onReorderQueuedPrompts,
    onSendQueuedPromptNow, renderQueuedPromptText,
  } = props;
  const { queuedPrompts, queue: { queueEdit, beginQueueEdit } } = state;
  const canShowQueuedPrompts =
    queuedPrompts.length > 0 &&
    !!(onEditQueuedPrompt || onBeginEditQueuedPrompt) &&
    !!onDeleteQueuedPrompt &&
    !!onReorderQueuedPrompts &&
    !!onSendQueuedPromptNow;
  return canShowQueuedPrompts && (
    <QueuedPromptsBand
      prompts={queuedPrompts}
      renderPromptText={renderQueuedPromptText}
      onEdit={beginQueueEdit}
      editingId={queueEdit?.id}
      onDelete={onDeleteQueuedPrompt}
      onReorder={onReorderQueuedPrompts}
      onSendNow={onSendQueuedPromptNow}
    />
  );
}

function renderComposerTopBand(props: ChatComposerProps, retainedNotice: ComposerNotice | null) {
  const { notice } = props;
  /* Notice band — height + opacity animate on enter/exit via the
      grid-rows 0fr↔1fr technique so add/remove transitions are smooth. */
  return (
    <div
      className={cx(
        styles.noticeAnimWrapper,
        notice ? styles.noticeAnimVisible : styles.noticeAnimHidden
      )}
      aria-hidden={!notice} data-composer-top-band={notice ? "notice" : undefined}
    >
      <div className={styles.noticeOverflowClip}>
        {retainedNotice && <NoticeBand notice={retainedNotice} />}
      </div>
    </div>
  );
}

/** A pending request takes the composer's place; the composer stays mounted (hidden) so its draft survives. */
function renderComposerApproval(props: ChatComposerProps, state: ComposerInteraction) {
  const { permissionRequest, permissionQueueCount = 1, onResolvePermission, onStop, agentName } = props;
  if (!permissionRequest || !onResolvePermission) return null;
  return (
    <ApprovalCard
      request={permissionRequest}
      queueCount={permissionQueueCount}
      mobile={state.mobile}
      agentName={agentName}
      draftHeld={!(state.editorRef.current?.isEmpty() ?? true)}
      onResolve={onResolvePermission}
      onStop={onStop}
    />
  );
}

function renderUsage(props: ChatComposerProps, state: ComposerInteraction, menus: ReturnType<typeof composerMenuValues>) {
  const { contextUsage } = props;
  const { selectedAgentItem, currentContextThreshold } = menus;
  if (contextUsage === undefined || (!contextUsage?.size && !currentContextThreshold)) return null;
  return <ContextUsageIndicator graded={state.compactDesktop} usage={contextUsage} threshold={currentContextThreshold}
    harness={selectedAgentItem ?? undefined} disabled={state.disabled} />;
}

function renderComposer(props: ChatComposerProps, state: ComposerInteraction, translate: Translate) {
  const { className, renderPhoneHeader } = props;
  const { insetRef, mobile, phoneCapsule, signedPhoneDraft, phoneEditor } = state;
  const { queueEdit, finishQueueEdit } = state.queue;
  const menus = composerMenuValues(props);
  const phoneDraft = phoneCapsule && signedPhoneDraft || undefined;
  const renderHeader = mobile ? renderPhoneHeader : undefined;
  const modelControl = renderComposerModel(props, state, menus);
  const promptEditor = renderComposerPromptEditor(props, state, translate);
  const approval = props.takeover || renderComposerApproval(props, state);
  return (
    <div ref={insetRef} data-inline-voice={state.compactDesktop || undefined} data-voice-enabled={!!props.voice || undefined} data-voice-recording={props.voice?.recording || undefined} data-slot="composer" data-mobile={mobile || undefined} data-phone-capsule={phoneCapsule || undefined} data-phone-chat-actions={phoneDraft} data-phone-inline-tools={phoneCapsule && !!props.phoneInlineTools || undefined} data-phone-chat-draft={phoneDraft} {...phoneVoiceAttributes(state.phoneVoice, state.voiceHint, !state.showPhoneAttach, phoneEditor.hasText)} data-phone-has-text={phoneEditor.hasText || undefined} data-phone-multiline={phoneEditor.multiline || undefined} data-phone-attachment-row={phoneEditor.attachmentRow || undefined} data-phone-expanded={phoneEditor.expanded || undefined} className={cx(styles.composerRoot, className)} onKeyDown={(event) => {
      if (queueEdit && event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229) {
        event.preventDefault(); finishQueueEdit(null);
      }
    }}>

      {approval}
      <div data-slot="composer-inputs" style={{ display: approval ? 'none' : 'contents' }}>
        {props.renderSelectors?.({
          agent: renderComposerAgent(props, state, menus.selectedAgentItem, translate),
          model: modelControl,
          permission: renderComposerPermission(props, state.disabled, translate),
          get usage() { return renderUsage(props, state, menus); },
          get ring() { return <ContextUsageIndicator compact usage={props.contextUsage} threshold={menus.currentContextThreshold} />; },
        })}
        {renderComposerQueueBand(props, state)}
        {props.above}
        {renderComposerTopBand(props, state.retainedNotice)}
        {renderComposerBar(props, state, translate, promptEditor, () => renderComposerToolbar(props, state, menus, translate, renderHeader, modelControl))}
        {phoneCapsule && props.phoneChatActions ? props.phoneChatActions(renderHeader?.(modelControl)) : renderHeader?.(modelControl)}
      </div>
    </div>
  );
}

function renderComposerBar(
  props: ChatComposerProps, state: ComposerInteraction, translate: Translate,
  promptEditor: React.ReactNode, renderToolbar: () => React.ReactNode,
) {
  const {
    notice, tone, attachmentStatus, attachmentExtra, onViewAttachment,
    onAttachmentsChange, onRetryAttachment, onAttachmentReadOnlyChange,
  } = props;
  const {
    disabled, dragActive, phoneCapsule, signedPhoneDraft, phoneEditor, handlePaste, handleDragOver, handleDragLeave,
    handleDrop,
  } = state;
  const { queueEdit } = state.queue;
  const { stripAttachments, removeAttachment } = state.files;
  const hasBand = !!notice;
  return (
    <div
      data-slot="composer-bar"
      data-draft-attachments={(!queueEdit && stripAttachments.length > 0) || undefined}
      data-drag-active={dragActive || undefined}
    className={styles.composerShell({ hasBand: !!hasBand, dragActive, tone })}
      onPaste={queueEdit ? undefined : handlePaste}
      onDragOver={queueEdit ? undefined : handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={queueEdit ? undefined : handleDrop}
    >
      {/* Attachment chips — anatomy vendored from assistant-ui (#5269), see composer-attachment-chip.tsx */}
      {!queueEdit && <ComposerAttachmentStrip attachments={stripAttachments} status={attachmentStatus} extra={attachmentExtra}
        onView={onViewAttachment} onRemove={onAttachmentsChange ? removeAttachment : undefined} onRetry={onRetryAttachment}
        onReadOnlyChange={onAttachmentReadOnlyChange} readOnlyLocked={disabled} removeIcon={signedPhoneDraft ? PhoneChatClose : undefined} />}

      {state.phoneVoice && <PhoneVoiceLayer voice={state.phoneVoice} hint={state.voiceHint} multiline={phoneEditor.multiline} />}
      {renderComposerEditorArea(props, state, promptEditor)}
      {renderComposerPhoneToggle(phoneCapsule, phoneEditor, translate, signedPhoneDraft)}
      {phoneCapsule && props.phoneInlineTools}
      {renderToolbar()}
    </div>
  );
}

function renderComposerEditorArea(props: ChatComposerProps, state: ComposerInteraction, promptEditor: React.ReactNode) {
  const { inputHeader, leading } = props;
  const { disabled, editorRef } = state;
  return (
    <div
      data-slot="composer-input"
      className={styles.editorArea}
      // @@@composer-click-target: focus when clicking padding and leave editor hit-testing alone.
      onMouseDown={(e) => {
        if (disabled || e.target !== e.currentTarget) return;
        e.preventDefault();
        editorRef.current?.focus();
      }}
    >
      {inputHeader}
      {leading ? (
        <div className={styles.editorLeadRow}>
          <span className={styles.editorLead}>{leading}</span>
          <div className={styles.editorLeadBody}>{promptEditor}</div>
        </div>
      ) : promptEditor}
    </div>
  );
}

function renderComposerPhoneToggle(phoneCapsule: boolean, phoneEditor: ComposerPhoneEditor, translate: Translate, chatDraft: boolean) {
  const key = phoneCapsule && ((chatDraft ? phoneEditor.canExpand : phoneEditor.attachmentRow) || phoneEditor.expanded) && <Button variant="ghost" size="base" icon
    data-phone-editor-toggle="" aria-expanded={phoneEditor.expanded && !phoneEditor.folding}
    aria-label={translate(phoneEditor.expanded && !phoneEditor.folding ? 'composer.collapseEditor' : 'composer.expandEditor')}
    onPointerDown={(event) => event.preventDefault()} onMouseDown={(event) => event.preventDefault()}
    onClick={phoneEditor.toggle}>{chatDraft ? <PhoneGlyphSwap swapped={phoneEditor.expanded && !phoneEditor.folding} main={<PhoneChatExpand />} alt={<PhoneChatCollapse />} /> : phoneEditor.expanded ? <Minimize /> : <Expand />}</Button>;
  return phoneCapsule && chatDraft ? <PhoneEditorKey leaving={<PhoneChatExpand />}>{key}</PhoneEditorKey> : key;
}

function renderComposerToolbar(
  props: ChatComposerProps, state: ComposerInteraction, menus: ReturnType<typeof composerMenuValues>, translate: Translate,
  renderHeader: ChatComposerProps['renderPhoneHeader'], modelControl: React.ReactNode,
) {
  const {
    beforeSubmit, toolbarExtra,
  } = props;
  const {
    disabled, toolbarDisclosure,
  } = state;
  const {
    selectedAgentItem,
  } = menus;
  const phoneChat = state.phoneCapsule && state.signedPhoneDraft;
  const dictating = state.compactDesktop && props.voice?.phase;
  if (props.voice?.recording && !phoneChat && !state.compactDesktop) return <ComposerRecordingRow voice={props.voice} disabled={disabled} phone={state.phoneCapsule} />;
  const attachment = renderComposerAttachmentButton(props, state, translate);
  return (
    <div
      data-slot="composer-toolbar"
      data-disclosure={toolbarDisclosure.level}
      ref={toolbarDisclosure.ref}
      className={styles.toolbar}
    >
      {/* Left: attach + permission (Codex 版式:模型那一组归右边,见 toolbarRight) */}
      <div data-slot="composer-actions-start" className={styles.toolbarLeft}>

        {dictating === 'live' && props.voice
          ? <ComposerToolbarButton aria-label={translate('voice.cancel')} onPointerDown={event => event.preventDefault()}
              onClick={props.voice.cancel}><X /></ComposerToolbarButton>
          : !phoneChat && attachment}
        {!props.renderSelectors && renderComposerPermission(props, state.disabled, translate)}
        {/* 外来控件(现在是「编程 | 通用」)要能按档位换形态,见 use-toolbar-disclosure。 */}
        <ToolbarDisclosureProvider value={toolbarDisclosure.level}>
          {toolbarExtra}
        </ToolbarDisclosureProvider>
      </div>

      {/* Right: usage donut + harness + model + send/stop */}
      <div data-slot="composer-actions-end" className={styles.toolbarRight}>
        {/* Harness (agent) selector first, then model — owner-specified order: gugu wants
            the Harness picked explicitly first rather than folded into the model trigger's icon. */}

        {!props.renderSelectors && renderComposerAgent(props, state, selectedAgentItem, translate)}
        {/* 模型 + 推理强度:Codex 点开是一个两行折叠面板,不是铺开的模型列表 ——
            「模型」和「推理强度」结构对称,各自显示当前值并向右飞出二级。
            解剖与那批注释随组件一起搬去了 `composer-model-menu.tsx`(#4981 A1),
            渲染出来的 DOM 一个字节都没变。 */}
        {!props.renderSelectors && renderUsage(props, state, menus)}
        {!props.renderSelectors && !renderHeader && modelControl}

        {beforeSubmit}
        {phoneChat ? renderSignedPhoneDraftActions(props, state, translate) : <>
          {props.voice && (state.compactDesktop
            ? <PhoneVoiceMicrophone voice={props.voice} disabled={disabled} desktop />
            : <ComposerMicrophone voice={props.voice} disabled={disabled} />)}
          {!dictating && renderComposerSendActions(props, state, translate)}
        </>}
      </div>
    </div>
  );
}

function renderSignedPhoneDraftActions(
  props: ChatComposerProps, state: ComposerInteraction, translate: Translate,
) {
  // While dictating the corner holds the microphone alone: nothing is sent before the voice is off.
  const hidden = state.showPhoneAttach || !!props.voice?.phase && !state.queue.queueEdit;
  return <PhoneDraftTools send={hidden ? null : renderComposerSendActions(props, state, translate)}>
    {props.voice && <PhoneVoiceMicrophone voice={props.voice} disabled={state.disabled} />}
  </PhoneDraftTools>;
}

function renderComposerAttachmentButton(props: ChatComposerProps, state: ComposerInteraction, translate: Translate) {
  const { onAttach } = props;
  const { phoneCapsule, disabled } = state;
  const { queueEdit } = state.queue;
  /* 附件在最左,用 + 而不是回形针 —— 这一格的语义是「往这条消息里加东西」,
      回形针窄化成了「附文件」。图标换了,行为没换,插的还是文件绝对路径的 @提及。 */
  return onAttach && (
    <ComposerToolbarButton
      data-phone-attachment={phoneCapsule || undefined}
      onPointerDown={phoneCapsule ? (event) => event.preventDefault() : undefined}
      onMouseDown={phoneCapsule ? (event) => event.preventDefault() : undefined}
      onClick={onAttach}
      disabled={disabled || !!queueEdit}
      aria-label={translate('composer.addAttachment')}
    >
      {phoneCapsule ? <Paperclip /> : <Plus />}
    </ComposerToolbarButton>
  );
}

function renderComposerPermission(props: ChatComposerProps, disabled: boolean, translate: Translate) {
  const {
    permissionModeOptions, selectedPermissionMode, detachedPermissionLabel, onPermissionModeChange,
    permissionMenuOpenRequest, permissionMenuFooter, onAttach,
  } = props;
  const permissionModeItems: ComposerPermissionModeItem[] = optionItems(permissionModeOptions);
  // 只在权限档是底排最左那一个时收紧内边距,让它和卡片左沿对齐。
  // harness/模型已经搬到右边,所以现在左边唯一可能排在它前面的是附件键。
  const permissionModeIsFirst = !onAttach;
  return permissionModeItems.length > 0 && (
    <ComboboxPopover<ComposerPermissionModeItem>
      items={permissionModeItems}
      value={selectedPermissionMode ?? null}
      onValueChange={(id) => onPermissionModeChange?.(id)}
      itemToKey={(item) => item.id}
      itemToLabel={(item) => item.name}
      isItemDisabled={(item) => item.disabled === true}
      disabled={disabled}
      searchPlaceholder={translate('common.search')}
      className={cx('gg-composer-permission-trigger', permissionModeIsFirst && styles.permissionModeTrigger)}
      contentStyle={{ minWidth: '12rem' }}
      openRequest={permissionMenuOpenRequest}
      // 权限键不画下拉箭头:ComboboxPopover 自己画一枚,只有这一处关掉;另外 8 个消费方(设置页等)不受影响。
      hideChevron
      triggerTitle={(selected) => selected?.name ?? detachedPermissionLabel?.name ?? translate('composer.permissions')}
      renderTrigger={(selected) => (
        <span
          ref={props.phoneChatActions || props.phoneInlineTools ? fitPhonePermission : undefined}
          data-slot="composer-permission-mode"
          data-permission-mode-id={selected?.id}
          // 档 2 起名字被收掉、只剩图标:悬停时把名字说出来。
          title={selected?.name ?? detachedPermissionLabel?.name ?? translate('composer.permissions')}
          className={cx(
            styles.permissionModeContent,
            (selected ?? detachedPermissionLabel)?.destructive && styles.permissionModeContentDestructive,
          )}
        >
          {/* @@@composer-permission-icon — 图标**只在名字被收掉之后**才出现
              (档 2 起,见 chat-composer.css.ts 里配对的 globalStyle)。

              owner 2026-09-07:「感叹号图标也没必要」—— 档 0 名字就写着「完全访问」,
              再挂一枚感叹号是把同一件事说两遍,而这一排最缺的就是横向空间。
              危险性在档 0 由**文字颜色**承担(destructive 那条是橙的),不靠图标。

              ❌ 但不能整枚删掉:档 2 起名字被藏,图标是这颗控件仅剩的身份 ——
              删了那一档就是个空药丸。形状随危险性换(⚠ / 盾)而不只换色调:
              余光里形状比色相好认,而这是底排唯一一个能造成破坏的控件。 */}
          {selected?.icon ? <span className={styles.permissionModeProvidedIcon}>{selected.icon}</span> : (selected ?? detachedPermissionLabel)?.destructive ? (
            <CircleAlert
              className={styles.permissionModeIcon}
              style={{ width: '0.75rem', height: '0.75rem', flexShrink: 0 }}
            />
          ) : (
            <ShieldCheck
              className={styles.permissionModeIcon}
              style={{ width: '0.75rem', height: '0.75rem', flexShrink: 0 }}
            />
          )}
          <span className={styles.permissionModeLabel}>
            {selected?.name ?? detachedPermissionLabel?.name ?? translate('composer.permissions')}
          </span>
        </span>
      )}
      renderItemDetail={renderComposerPermissionDetail}
      renderFooter={permissionMenuFooter ? () => permissionMenuFooter : undefined}
      renderItem={(item) => (
        <span className={menu.menuRowLabel} data-permission-mode-id={item.id}>{item.name}</span>
      )}
    />
  );
}

function renderComposerPermissionDetail(item: ComposerPermissionModeItem) {
  return item.description || item.detail ? (
    <div className={styles.permissionModeDetail} data-slot="permission-mode-detail">
      {item.description && <div>{item.description}</div>}
      {item.detail && <div className={styles.permissionModeCost}>{item.detail}</div>}
    </div>
  ) : null;
}

function renderComposerAgent(
  props: ChatComposerProps, { disabled, inputRef }: ComposerInteraction,
  selectedAgentItem: ReturnType<typeof selectedAgentView>['item'], translate: Translate,
) {
  const {
    agentOptionsLoading = false, agentOptions, agentLocked = false, hideLockedAgent = false,
    selectedAgent, onAgentChange, onAgentAction,
  } = props;
  if (agentOptionsLoading) return <ComposerAgentLoading title={translate('composer.agentsLoading')} lastShown={props.lastShown?.agent} />;
  return agentOptions && agentOptions.length > 0 && !(agentLocked && hideLockedAgent) && (
    <ComposerAgentSelector
      options={agentOptions}
      selectedId={selectedAgent}
      onSelect={(id) => onAgentChange?.(id)}
      onAction={onAgentAction && ((id) => {
        // The action opens another surface, without selecting the row. Its Sheet returns focus to this editor.
        inputRef.current?.focus({ preventScroll: true });
        onAgentAction(id);
      })}
      locked={agentLocked}
      disabled={disabled}
      label={translate('composer.agent')}
      searchPlaceholder={translate('composer.searchAgents')}
      lockedLabel={selectedAgentItem
        ? translate('composer.agentLocked', { agentName: selectedAgentItem.name })
        : undefined}
      optionTestIdPrefix="composer-agent-option"
      searchTestId="composer-agent-search"
    />
  );
}

function renderComposerSendActions(props: ChatComposerProps, state: ComposerInteraction, translate: Translate) {
  const { showSubmitButton = true } = props;
  const { showStop } = state;
  if (state.queue.queueEdit) return renderComposerSaveActions(state, state.queue.queueEdit, translate);
  if (!showSubmitButton) return null;
  if (props.voice?.pending && !props.voice.recording) return (
    <Button variant="primary" size="base" icon className={cx(styles.sendButtonRound, styles.sendButtonInk)}
      data-composer-action="send" data-phone-send={state.phoneCapsule || undefined} aria-busy="true" disabled aria-label={translate('composer.sendMessage')}>
      <LoadingIndicator size="inline" />
    </Button>
  );
  const call = props.voiceCall;
  if (call && state.emptyForCall && !props.voice?.recording && !props.voice?.phase) return (
    <Button key="call" type="button" variant="primary" size="base" icon
      className={cx(styles.sendButtonRound, styles.sendButtonInk)}
      data-composer-action="call" data-voice-call-entry="" data-phone-send={state.phoneCapsule || undefined}
      aria-label={call.label} title={call.label} disabled={state.disabled || call.disabled}
      onClick={() => {
        // A draft can arrive before the editor's change notification, including during IME composition.
        if (!state.editorRef.current?.getText().trim()) call.start();
      }}>
      <Phone />
    </Button>
  );
  return showStop ? renderComposerStopAction(props, state, translate) : renderComposerSendAction(state, translate, state.phoneCapsule && state.signedPhoneDraft ? PhoneChatArrowUp : ArrowUp);
}

function renderComposerSaveActions(state: ComposerInteraction, queueEdit: ComposerQueuedPromptEdit, translate: Translate) {
  const { editorRef, disabled } = state;
  const { finishQueueEdit } = state.queue;
  return (
    <>
      <Button type="button" variant="ghost" size="sm" disabled={!!queueEdit.pending}
        onClick={() => finishQueueEdit(null)}>{translate('common.cancel')}</Button>
      <Button type="button" variant="primary" size="sm" disabled={disabled || !!queueEdit.pending || !queueEdit.text.trim()}
        onClick={() => finishQueueEdit(editorRef.current?.getText() ?? '')}>{translate('common.save')}</Button>
    </>
  );
}

function renderComposerStopAction(props: ChatComposerProps, state: ComposerInteraction, translate: Translate) {
  const { stopDisabled = false, onStop } = props;
  const { disabled, phoneCapsule, phoneActions, stopPointer } = state;
  return (
    <Button
      variant="primary"
      tone="destructive"
      size="base"
      icon
      className={styles.sendButtonRound}
      data-composer-action="stop"
      data-phone-send={phoneCapsule || undefined}
      disabled={disabled || stopDisabled}
      aria-busy={stopDisabled || undefined}
      onPointerDown={phoneActions ? (event) => { stopPointer.current = event.pointerId; } : undefined}
      onPointerCancel={phoneActions ? () => { stopPointer.current = null; } : undefined}
      onClick={phoneActions ? (event) => {
        // A touch begun on pending Send can be retargeted here when the commit ends.
        const pointerId = 'pointerId' in event.nativeEvent ? event.nativeEvent.pointerId : undefined;
        const startedHere = stopPointer.current !== null && (pointerId === undefined || stopPointer.current === pointerId);
        stopPointer.current = null;
        if (startedHere || event.detail === 0) onStop?.();
      } : onStop}
      aria-label={translate('composer.stopGeneration')}
    >
      <span className={styles.stopIcon} aria-hidden="true" />
    </Button>
  );
}

function renderComposerSendAction(state: ComposerInteraction, translate: Translate, SendIcon: IconComponent) {
  const {
    phoneCapsule, mobile, handleSubmit, editorRef, disabled, canSubmit,
  } = state;
  return (
    <Button
      variant="primary"
      size="base"
      icon
      className={cx(styles.sendButtonRound, styles.sendButtonInk)}
      data-composer-action="send"
      data-phone-send={phoneCapsule || undefined}
      onPointerDown={mobile ? (event) => event.preventDefault() : undefined}
      onClick={() => handleSubmit(editorRef.current?.getText() ?? '')}
      disabled={disabled || !canSubmit}
      aria-label={translate('composer.sendMessage')}
    >
      <SendIcon />
    </Button>
  );
}

/** A mention is one unbreakable token: in a column too narrow for it, it clips its name and the line stays one line
 * high. That draft does not fit beside the tools either. */
function clipsMention(editor: HTMLElement): boolean {
  return Array.from(editor.querySelectorAll<HTMLElement>('[data-mention-id] > span'))
    .some(name => name.scrollWidth > name.clientWidth);
}

/** Preserve the editor and its selection when moving the toolbar below a wrapped draft. */
function useDesktopWrap(root: React.RefObject<HTMLDivElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const node = root.current;
    if (!enabled || !node) return;
    const input = node.querySelector<HTMLElement>('[data-slot="composer-input"]');
    const editor = input?.querySelector<HTMLElement>('[contenteditable]');
    if (!input || !editor) return;

    const stacked = 'data-draft-stacked';
    let frame = 0;
    const measure = () => {
      frame = 0;
      // Hidden composers have no width. The editor column alone can be squeezed to none by the tools, which stacks it.
      if (!node.clientWidth || holdsLayout(node, editor)) return;
      const line = getComputedStyle(editor).lineHeight;
      const limit = parseFloat(line) + 1;
      if (!Number.isFinite(limit)) return;
      if (input.style.getPropertyValue('--draft-line') !== line) input.style.setProperty('--draft-line', line);
      const wraps = () => editor.offsetHeight > limit || clipsMention(editor);
      if (wraps()) {
        node.toggleAttribute(stacked, true);
      } else if (node.hasAttribute(stacked)) {
        // One line at full width may still wrap beside the tools. Only this
        // ambiguous case needs a second layout at the original inline width.
        node.removeAttribute(stacked);
        if (wraps()) node.setAttribute(stacked, '');
      }
    };

    // Coalesce edits (including IME updates) before paint. Never resize the
    // toolbar from inside a ResizeObserver delivery, which it also observes.
    const schedule = () => { frame ||= requestAnimationFrame(measure); };
    const resize = new ResizeObserver(schedule);
    const edits = new MutationObserver(schedule);
    resize.observe(editor);
    edits.observe(editor, { childList: true, subtree: true, characterData: true });
    editor.addEventListener('compositionend', schedule);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      edits.disconnect();
      editor.removeEventListener('compositionend', schedule);
      node.removeAttribute(stacked);
      input.style.removeProperty('--draft-line');
    };
  }, [enabled, root]);
}
