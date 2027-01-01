import { notify } from '@/lib/notices';
import { useSessionPhoneTray } from '@/components/chat/useSessionPhoneTray';
import { messageForUser } from '@/lib/userFacingError';
import { useAttachmentFileSelection } from '@/hooks/useAttachmentFileSelection';
import { ChatComposer, MessageProvider, formatAttachmentSize, type ComposerAttachment, type PromptEditorRef } from "@gugu/session-ui/react/components";
import { SessionUiTheme } from "@/components/sessionpage/SessionUiTheme";
import { useLocale } from "@/i18n";
import { useTheme } from "@/store/theme";
import { useMobileShell } from "@/hooks/useMobileShell";
import { useDraftAttachmentPreview } from "../chat/useDraftAttachmentPreview";
import { createLocalSessionMentionProvider } from "@/session/renderer/lib/chat/local-session-mention-provider";
import { useSessionAgentCreationTools } from "@/session/renderer/lib/chat/use-session-agent-creation-tools";
import { useSessionMentionDrop } from "@/session/renderer/lib/chat/use-session-mention-drop";
import { translateSessionMessage } from "@/session/renderer/localization/locale-store";
import { ComposerExtras, ComposerInputHeader, useComposerPhoneTray, useComposerAttachmentReplace, useComposerBeforeSubmit, useComposerLongPasteAsFile, useComposerComponent, useComposerEditorRef, useComposerPlaceholder, useComposerStop } from "./composer-extras";
import { useAuiCopy } from "./copy";
import { useAuiState, useAui } from "@assistant-ui/react";
import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";

/** The thread's phone tray: it picks, and the files go to the runtime's own attachment entry, which gives them their ids. */
function useThreadPhoneTray({ mobile, disabled, attachable, editor, picker, addFiles, files, remove }: {
  mobile: boolean; disabled: boolean; attachable: boolean
  editor: RefObject<PromptEditorRef | null>; picker: RefObject<HTMLInputElement | null>
  addFiles: (files: File[]) => void; files: File[]; remove: (file: File) => void
}) {
  const slot = useComposerPhoneTray();
  const tray = useSessionPhoneTray({ mobile, enabled: mobile && !disabled && (slot?.enabled ?? true), shown: true,
    session: slot?.scope ?? 'thread', editor, fileInput: picker, addFiles, draft: { files, remove }, attachable });
  const actions = mobile ? () => tray.actions(slot?.controls, attachable) : undefined;
  return { ...tray, actions, controls: slot?.controls };
}

export function ThreadComposer({ autoFocus, submitOnEnter, sendDisabled, onEmptySubmit }: { onEmptySubmit?: () => Promise<void>; autoFocus: boolean; submitOnEnter: boolean; sendDisabled: boolean }) {
  const beforeSubmit = useComposerBeforeSubmit();
  const longPasteAsFile = useComposerLongPasteAsFile();
  const c = useAuiCopy();
  const { resolvedLocale } = useLocale();
  const { theme } = useTheme();
  const mobile = useMobileShell();
  const Composer = useComposerComponent() ?? ChatComposer;
  const composer = useAui().composer;
  const { text, attachments, isEmpty, canSend } = useAuiState((s) => s.composer);
  const fileSelection = useAttachmentFileSelection(attachments, composer);
  const { isRunning, isDisabled, capabilities } = useAuiState((s) => s.thread);
  const hostStop = useComposerStop();
  const replaceAttachment = useComposerAttachmentReplace();
  const draftPreview = useDraftAttachmentPreview(null, mobile, (id) => attachments.find((attachment) => attachment.id === id)?.file, replaceAttachment);
  const placeholder = useComposerPlaceholder() ?? c.placeholder;
  const editor = useRef<PromptEditorRef | null>(null);
  const hostEditor = useComposerEditorRef();
  const receiveEditor = useCallback((handle: PromptEditorRef | null) => {
    editor.current = handle;
    if (hostEditor) hostEditor.current = handle;
  }, [hostEditor]);
  const picker = useRef<HTMLInputElement>(null);
  const previews = useRef(new Map<File, string>());
  const { byEngine, renderMentionIcon } = useSessionAgentCreationTools();
  const mentionProvider = useMemo(() => createLocalSessionMentionProvider({ creationToolsByEngine: byEngine }), [byEngine]);
  useEffect(() => {
    if (editor.current?.getText() !== text) editor.current?.setText(text);
  }, [text]);
  useEffect(() => { if (autoFocus) editor.current?.focus(); }, [autoFocus]);
  useEffect(() => {
    for (const [file, url] of previews.current) {
      if (!attachments.some((attachment) => attachment.file === file)) {
        URL.revokeObjectURL(url);
        previews.current.delete(file);
      }
    }
  }, [attachments]);
  useEffect(() => {
    const urls = previews.current;
    return () => { for (const url of urls.values()) URL.revokeObjectURL(url); };
  }, []);
  const chips: ComposerAttachment[] = attachments.map(({ id, name, type, status, file }) => {
    if (type === 'image' && file && !previews.current.has(file)) previews.current.set(file, URL.createObjectURL(file));
    const failed = status.type === 'incomplete';
    const progress = status.type === 'running' ? Math.floor(status.progress * 100) : undefined;
    return { id, name, kind: type === 'image' ? 'image' : 'file',
      previewUrl: file ? previews.current.get(file) : undefined,
      state: failed ? 'error' : progress !== undefined ? 'uploading' : 'done', progress,
      meta: failed ? status.message : progress !== undefined ? `${progress}%` : file ? formatAttachmentSize(file.size) : undefined,
      cancelable: true, retryable: failed && !!file };
  });
  const addFiles = (files: File[]) => fileSelection.choose(files).forEach(picked => {
    void composer.addAttachment(picked.file).catch((error: unknown) => {
      fileSelection.release([picked]);
      notify({ title: translateSessionMessage('composer.attachmentUploadFailed'), description: messageForUser(error), tier: 'error' });
    });
  });
  const dropFiles = capabilities.attachments ? addFiles : undefined;
  const phoneTray = useThreadPhoneTray({ mobile, disabled: isDisabled, attachable: capabilities.attachments, editor, picker, addFiles,
    files: attachments.flatMap((attachment) => attachment.file ?? []), remove: (file) => {
      for (const attachment of attachments) if (attachment.file === file) void composer.attachment({ id: attachment.id }).remove();
    } });
  const inlineCreation = mobile && !!onEmptySubmit;
  const { dataDropTypes, onDataDropped } = useSessionMentionDrop({ provider: mentionProvider, editorApiRef: editor, attachFiles: dropFiles });
  return (
    <SessionUiTheme theme={theme}>
      <MessageProvider locale={resolvedLocale} translate={translateSessionMessage}>
        {capabilities.attachments && <input ref={picker} type="file" multiple hidden onChange={(event) => { addFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }} />}
        <Composer editorApiRef={receiveEditor} mobile={mobile} placeholder={placeholder}
          editorOptions={{ enterBehavior: submitOnEnter ? 'submit' : 'newline', clearOnSubmit: false, inputRef: phoneTray.inputRef }}
          disabled={isDisabled} allowEmptySubmit={!!onEmptySubmit} canSubmit={!sendDisabled && (canSend || (!!onEmptySubmit && isEmpty)) && (!isRunning || capabilities.queue)}
          isWorking={!!hostStop && isEmpty} stopDisabled={hostStop?.stopping}
          onStop={hostStop?.onStop} onInputChange={(value) => composer.setText(value)} onSubmit={() => {
            if (beforeSubmit?.() === false) return;
            if (onEmptySubmit && composer.getState().isEmpty) return onEmptySubmit();
            composer.send();
          }}
          onAttach={capabilities.attachments && !mobile ? () => picker.current?.click() : undefined}
          phoneChatActions={inlineCreation ? () => phoneTray.controls : phoneTray.actions}
          phoneInlineTools={inlineCreation && phoneTray.keys(capabilities.attachments)}
          onFilesDropped={dropFiles} longPasteAsFile={longPasteAsFile} onImageFilesDropped={dropFiles}
          attachments={chips} onViewAttachment={mobile ? draftPreview.open : undefined}
          onAttachmentsChange={capabilities.attachments ? (next) => { for (const attachment of attachments) if (!next.some((chip) => chip.id === attachment.id)) void composer.attachment({ id: attachment.id }).remove(); } : undefined}
          onRetryAttachment={(id) => { const file = attachments.find((attachment) => attachment.id === id)?.file; if (file) void composer.attachment({ id }).remove().then(() => composer.addAttachment(file)); }}
          toolbarExtra={<ComposerExtras />} inputHeader={<ComposerInputHeader />} mentionProvider={mentionProvider} renderMentionIcon={renderMentionIcon}
          dataDropTypes={dataDropTypes} onDataDropped={onDataDropped} />
        {phoneTray.photoInputs}
        {phoneTray.panel}
        {draftPreview.panel}
      </MessageProvider>
    </SessionUiTheme>
  );
}
