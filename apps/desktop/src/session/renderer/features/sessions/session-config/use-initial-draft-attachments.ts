import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  readAttachmentPreviewText,
  type ComposerAttachment,
} from '@gugu/session-ui/react/components';
import type { LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines';
import { useAttachmentFileSelection } from '@/hooks/useAttachmentFileSelection';
import type { FolderFileTarget } from '@/lib/attachmentsEndpoint';
import { useComposerFileUploads } from '@renderer/features/sessions/acp/use-composer-file-uploads';
import type { SessionTranslate } from '@renderer/localization/use-session-messages';
import type { ComposerDraft } from '../composer-drafts';

/**
 * 预览用的 blob URL 必须显式回收:图片 chip 的 previewUrl 是 `URL.createObjectURL` 铸的,
 * 不 revoke 就会把这张图的字节钉在 renderer 里直到进程退出(发一次钉一张)。
 * ChatComposer 只在用户点 × 时 revoke,发送成功与队列裁剪这两条路要自己收。
 */
function releaseAttachmentPreview(attachment: { previewUrl?: string }): void {
  if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl);
}

export function useInitialDraftAttachments(
  draft: ComposerDraft | undefined,
  translate: SessionTranslate,
) {
  // #4325 —— 待发队列(两条通道共用)。composer 是这些文件的唯一保管者:一件真的送达了才
  // 把它移走,所以「屏幕上还剩什么」逐字等于「重试还要发什么」,不需要第二份快照。
  const [localAttachments, setLocalAttachments] = useState<ComposerAttachment[]>([]);
  const attachments = draft ? draft.attachments : localAttachments;
  const fileSelection = useAttachmentFileSelection(attachments, draft);
  const setAttachmentsState: Dispatch<SetStateAction<ComposerAttachment[]>> = useCallback((next) => {
    if (!draft) { setLocalAttachments(next); return; }
    const chips = typeof next === 'function' ? next(draft.attachments) : next;
    draft.setPending(chips.flatMap(chip => {
      const source = draft.pending.find(entry => entry.chip.id === chip.id);
      return source ? [{ chip, file: source.file }] : [];
    }));
  }, [draft]);
  // 用户**自己**动过附件多少次(见 use-create-session-callback 的 deliveryErrorSubject)。
  const [attachmentEditSeq, setAttachmentEditSeq] = useState(0);
  // path-mention 通道:同一个队列,送达时放进首轮所在那个会话的文件夹(派成任务卡:那个群,建任务之前;否则:任务建好后
  // 这个 agent 的私聊,P3),进度在 chip 上,与任务内输入框同一套(use-composer-file-uploads.ts)。
  const pendingAttachmentFilesRef = useRef(new Map<string, File>());
  const attachmentsRef = useRef<ComposerAttachment[]>([]);
  const placeTarget = useRef<() => Promise<FolderFileTarget>>(() => Promise.reject(new Error('no task to attach to yet')));
  const placements = useComposerFileUploads({ to: () => placeTarget.current(), setAttachments: setAttachmentsState, translate });
  const placeAttachments = useCallback(async (to: () => Promise<FolderFileTarget>, placed: Map<File, LinkedFolderFile>) => {
    placeTarget.current = to;
    const entries = [...pendingAttachmentFilesRef.current].flatMap(([id, file]) => {
      const chip = attachmentsRef.current.find((attachment) => attachment.id === id);
      return chip ? [{ chip, file }] : [];
    });
    return placements.placeEach(entries, placed);
  }, [placements]);
  const enqueueAttachments = useCallback(async (files: File[]) => {
    const selected = fileSelection.choose(files);
    if (!selected.length) return;
    draft?.holdCardSend(); // before the preview is read: the send must not leave without the file
    try {
      const queued = await Promise.all(
        selected.map(async ({ file, id }) => {
          if (!draft) pendingAttachmentFilesRef.current.set(id, file);
          const image = file.type.toLowerCase().startsWith('image/');
          // chip 点开看的内容,入列时就得在手上(#5269)。
          const preview = image ? undefined : await readAttachmentPreviewText(file);
          return {
            id,
            name: file.name,
            kind: image ? ('image' as const) : ('file' as const),
            mimeType: file.type,
            previewUrl: image ? URL.createObjectURL(file) : undefined,
            previewText: preview?.text,
            previewTruncated: preview?.truncated,
          };
        })
      );
      if (draft) draft.setPending([...draft.pending, ...queued.map((chip, index) => ({ chip, file: selected[index]!.file }))]);
      else setAttachmentsState((current) => [...current, ...queued]);
      setAttachmentEditSeq((seq) => seq + 1);
    } catch (error) {
      fileSelection.release(selected);
      for (const { id } of selected) pendingAttachmentFilesRef.current.delete(id);
      throw error;
    }
  }, [draft, fileSelection, setAttachmentsState]);
  const setAttachments = useCallback((next: ComposerAttachment[]) => {
    // ChatComposer 是从它手上那份(可能已经过期的)props 算出 next 的。发送中途点掉某个 chip 时,
    // 那份快照里可能还留着刚刚送达、已被 dropAttachment 移走的那一件 —— 原样写回去会把它**复活**成
    // 一个没有 File 撑着的 chip:发不出去、又让 hasTurnContent 恒真。所以只允许做减法:
    // 交集 = 用户还留着的 ∩ 确实还有 File 的。
    const kept = next.filter((attachment) => draft ? draft.pending.some(({ chip }) => chip.id === attachment.id) : pendingAttachmentFilesRef.current.has(attachment.id));
    const live = new Set(kept.map((attachment) => attachment.id));
    placements.keepOnly(live);
    setAttachmentsState((current) => {
      for (const attachment of current) {
        if (!live.has(attachment.id)) releaseAttachmentPreview(attachment);
      }
      return kept;
    });
    if (!draft) for (const id of [...pendingAttachmentFilesRef.current.keys()]) {
      if (!live.has(id)) pendingAttachmentFilesRef.current.delete(id);
    }
    setAttachmentEditSeq((seq) => seq + 1);
  }, [draft, placements, setAttachmentsState]);
  const dropAttachment = useCallback((id: string) => {
    pendingAttachmentFilesRef.current.delete(id);
    placements.forget(id);
    setAttachmentsState((current) => {
      const going = current.find((attachment) => attachment.id === id);
      if (going) releaseAttachmentPreview(going);
      return current.filter((attachment) => attachment.id !== id);
    });
  }, [placements, setAttachmentsState]);
  const pendingAttachmentFiles = useCallback(
    () => draft ? draft.pending.map(({ chip, file }) => ({ id: chip.id, file })) : [...pendingAttachmentFilesRef.current].map(([id, file]) => ({ id, file })),
    [draft]
  );
  // chip 的 ×、送达都各自 revoke 了;唯独整棵子树被卸走时没人收 —— 那会把每张
  // 排过队的图的字节钉在 renderer 里直到进程退出。
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);
  useEffect(() => () => {
    // Keyed previews belong to the draft or its submitted request, across page lifetimes.
    if (draft) return;
    for (const attachment of attachmentsRef.current) {
      releaseAttachmentPreview(attachment);
    }
  }, [draft]);
  const takeDraft = useCallback(() => {
    if (!draft) throw new Error('No shared creation draft');
    const submitted = draft.take();
    attachmentsRef.current = [];
    return submitted;
  }, [draft]);
  return {
    attachments,
    attachmentEditSeq,
    enqueueAttachments,
    pendingAttachmentFiles,
    dropAttachment,
    placeAttachments,
    retryAttachment: placements.retry,
    setAttachments,
    takeDraft,
  };
}
