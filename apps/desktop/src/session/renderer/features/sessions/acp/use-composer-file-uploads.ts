/**
 * 任务输入框里那一排附件 chip(图片与文件同一条,P3):每一件放进这个 agent 私聊的文件夹(不发消息,和「文件」
 * 上传同一个放法 `placeFolderFile`),这一轮的话里带着它们的链接发出去(`composerTurnText`)。
 * product spec:**贴上来就开始放**,进度写在 chip 上;× 掉 = 取消(已经放进文件夹的那份留着也无妨);
 * 失败在 chip 上说、能重试,有一件失败就不发;发送时还没放完 ❌ 等:交给这一轮带着走(`handOver`)。
 */
import { metadataSeparator } from '@/i18n/format'
import { transferBudgetText } from '@/lib/files/transferBudgetText';
import { transferPercent } from '@/lib/files/transferPercent';
import type { ComposerAttachment } from '@gugu/session-ui/react/components';
import type { LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines';
import { AttachmentsError, attachmentSizeLimit } from '@gugu/core/cloud/attachmentsApi';
import { useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import { placeFolderFile, type FolderFileTarget } from '@/lib/attachmentsEndpoint';
import { holdTurnFile } from '@/lib/outbox/kinds/sessionInput';
import { selectedScreenshot, isPastedScreenshot, screenshotPreview } from '@/lib/pastedScreenshot';
import { formatBytes } from '@renderer/utils/formatBytes';
import { log } from '@renderer/utils/logger';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';

type Translate = (key: SessionMessageLookupKey, values?: Record<string, string | number>) => string;

type Upload = { file: File; controller: AbortController; settled: Promise<boolean>; placed: LinkedFolderFile | null; status: 'running' | 'done' | 'failed' };

function progressMeta(sent: number, total: number): string {
  const percent = total > 0 ? transferPercent(sent, total) : 100;
  return `${formatBytes(sent)} / ${formatBytes(total)}${metadataSeparator()}${percent}%`;
}

type ComposerFileUploadArgs = {
  /** 这个 agent 的私聊:第一次放附件时才问,只问一次(问失败了下一次再问)。 */
  to: () => Promise<FolderFileTarget>;
  setAttachments: Dispatch<SetStateAction<ComposerAttachment[]>>;
  translate: Translate;
};

function readFileAsDataUrl(file: File): Promise<string | undefined> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}

export function createComposerFileUploads(readArgs: () => ComposerFileUploadArgs) {
  // 回调要稳定(输入框的 props 靠它们),参数每次渲染都新:取用时读最新的那份。
  const uploads = new Map<string, Upload>();
  const target: { current: Promise<FolderFileTarget> | null } = { current: null };

  const patch = (
    (chipId: string, next: Partial<ComposerAttachment>) =>
      readArgs().setAttachments((prev) => prev.map((att) => (att.id === chipId ? { ...att, ...next } : att)))
  );

  const start = (chipId: string, file: File) => {
    const controller = new AbortController();
    const upload: Upload = { file, controller, settled: Promise.resolve(false), placed: null, status: 'running' };
    uploads.set(chipId, upload);
    const active = () => !controller.signal.aborted && uploads.get(chipId) === upload;
    // A pasted screenshot (registerPastedScreenshot, wherever the paste landed) goes as its compressed copy.
    const screenshot = isPastedScreenshot(file);
    patch(chipId, { state: 'uploading', progress: screenshot ? undefined : 0, cancelable: true, retryable: undefined,
      meta: screenshot ? readArgs().translate('composer.screenshotPreparing') : progressMeta(0, file.size) });
    const to = (target.current ??= readArgs().to().catch((error: unknown) => { target.current = null; throw error; }));
    let selected = file;
    upload.settled = Promise.all([screenshot ? selectedScreenshot(file) : Promise.resolve(file), to]).then(async ([source, destination]) => {
      controller.signal.throwIfAborted();
      selected = source;
      const previewUrl = screenshot ? await screenshotPreview(source) : undefined;
      controller.signal.throwIfAborted();
      if (active()) patch(chipId, { name: source.name, mimeType: source.type, progress: 0, meta: progressMeta(0, source.size), ...(previewUrl ? { previewUrl } : {}) });
      return placeFolderFile(source, destination, { signal: controller.signal, onProgress: (sent, total) => {
        if (active()) patch(chipId, { progress: total > 0 ? Math.min(100, (sent / total) * 100) : 100, meta: progressMeta(sent, total) });
      } });
    }).then((placed) => {
      if (!active()) return false;
      upload.placed = placed;
      upload.status = 'done';
      patch(chipId, { state: 'done', progress: undefined, cancelable: undefined, meta: formatBytes(selected.size) + (selected !== file ? ` (${readArgs().translate('composer.screenshotCompressed')})` : '') });
      return true;
    }, (error: unknown) => {
      upload.status = 'failed';
      if (!active()) return false;
      log.warn('composer attachment placement failed', { name: file.name, error: String(error) });
      const tooLarge = error instanceof AttachmentsError && error.code === 'too_large';
      const code = (error as { code?: string })?.code;
      const key = code === 'task_identity_missing' ? 'composer.attachmentIdentityRequired'
        : tooLarge ? 'composer.attachmentTooLarge' : 'composer.attachmentUploadFailed';
      // A used-up transfer allowance (`@@@transfer-full`) says so, with no retry into the same refusal.
      const full = transferBudgetText(error);
      const limit = tooLarge ? attachmentSizeLimit(error) : null;
      patch(chipId, { state: 'error', progress: undefined, cancelable: undefined,
        meta: full ?? (limit ? readArgs().translate('composer.attachmentOverLimit', { limit }) : readArgs().translate(key)), retryable: !full && !tooLarge && code !== 'task_identity_missing' });
      return false;
    });
    return upload.settled;
  };

  /** 上一枚 chip(已经在条上的就地接着用)并立刻开始放。 */
  const add = (
    (chip: ComposerAttachment, file: File) => {
      const placing = { ...chip, state: 'uploading' as const, progress: 0, cancelable: true };
      readArgs().setAttachments((prev) => prev.some((att) => att.id === chip.id)
        ? prev.map((att) => (att.id === chip.id ? placing : att))
        : [...prev, placing]);
      const settled = start(chip.id, file);
      // 粘贴的截图由 start 按选中的那份出预览;其余还没有预览的图片在这里读一份缩略图。
      if (chip.kind === 'image' && !chip.previewUrl && !isPastedScreenshot(file)) {
        void readFileAsDataUrl(file).then((previewUrl) => {
          if (previewUrl && uploads.get(chip.id)?.file === file) patch(chip.id, { previewUrl });
        });
      }
      return settled;
    }
  );

  const retry = (
    (chipId: string) => {
      const upload = uploads.get(chipId);
      if (upload?.status === 'failed') void start(chipId, upload.file);
    }
  );

  /** 还没放进去的才取消:放好的那份,跟着它还在上传的东西(预览)不随 chip 一起停。 */
  const cancel = (upload: Upload | undefined) => { if (upload && upload.status !== 'done') upload.controller.abort(); };

  /** 输入框报来的剩下那几枚:不在里面的不再管(还在放就取消)。 */
  const keepOnly = ((ids: ReadonlySet<string>) => {
    for (const [chipId, upload] of uploads) {
      if (ids.has(chipId)) continue;
      cancel(upload);
      uploads.delete(chipId);
    }
  });

  /** 发送前:等还在放的放完。全都成了 → true。 */
  const waitForUploads = (async (): Promise<boolean> => {
    const results = await Promise.all([...uploads.values()].map((upload) => upload.settled));
    return results.every(Boolean);
  });

  /** 这一枚发出去了 / 不要了:不再管(还在放就取消)。 */
  const forget = ((chipId: string) => {
    cancel(uploads.get(chipId));
    uploads.delete(chipId);
  });

  /**
   * One send's files, each placed at most once into one chat: `placed` is that chat's record, by file. A file it has is
   * not placed again; any other is placed now, into the destination asked anew (an earlier placement of its chip, done
   * or not, may be another chat's); each that goes in is recorded in `placed`. All in → their files in the chips'
   * order; else null.
   */
  const placeEach = (async (entries: readonly { chip: ComposerAttachment; file: File }[], placed: Map<File, LinkedFolderFile>): Promise<LinkedFolderFile[] | null> => {
    target.current = null;
    const placing = entries.filter(({ file }) => !placed.has(file));
    for (const { chip, file } of placing) {
      forget(chip.id);
      void add(chip, file);
    }
    await waitForUploads();
    for (const { chip, file } of placing) {
      const folderFile = uploads.get(chip.id)?.placed;
      if (folderFile) placed.set(file, folderFile);
    }
    return entries.every(({ file }) => placed.has(file)) ? entries.map(({ file }) => placed.get(file)!) : null;
  });

  /** 有没有放失败的:那一件的 chip 上写着为什么、能重试,这一轮不发。 */
  const failed = (chipIds: readonly string[]) => chipIds.some((id) => uploads.get(id)?.status === 'failed');

  /**
   * 发送时把这几枚 chip 的文件交给这一轮(❌ 等它们放完):已经放进文件夹的按文件夹文件走;还在放的就地停下,
   * 文件跟着这一轮走,发出去时再放(`holdTurnFile`)。两种都从本机画,第一帧就有图。答每枚 chip 的文件。
   */
  const handOver = async (chipIds: readonly string[]): Promise<Map<string, LinkedFolderFile>> => {
    const fileOf = new Map<string, LinkedFolderFile>();
    let folderChatId: string | undefined;
    for (const id of chipIds) {
      const upload = uploads.get(id);
      if (!upload) continue;
      const file = await selectedScreenshot(upload.file);
      if (upload.placed) { fileOf.set(id, await holdTurnFile(file, { inFolder: upload.placed })); continue; }
      // Keep the chip retryable if the shared folder lookup fails before the turn can take it.
      folderChatId ??= (await (target.current ??= readArgs().to().catch((error: unknown) => { target.current = null; throw error; }))).chatId;
      upload.controller.abort();
      uploads.delete(id);
      fileOf.set(id, await holdTurnFile(file, { folderChatId }));
    }
    return fileOf;
  };

  const replaceImage = (chipId: string, original: File, edited: File, hasLocalPreview?: boolean) => {
    if (uploads.get(chipId)?.file !== original) throw new Error(readArgs().translate('attachmentViewer.unavailable'));
    // Keep the editor's attachment ID at its inline position. The new bytes start a new placement.
    forget(chipId);
    void add({ id: chipId, kind: 'image', name: edited.name, mimeType: edited.type, hasLocalPreview }, edited);
  };

  /** 这枚 chip 是不是这里在管(放着、放好、失败)。 */
  const has = ((chipId: string) => uploads.has(chipId));

  /** 发出去了:账清空(文件留在私聊文件夹里,这一轮的话里链着它们);私聊下次再问。 */
  const clear = (() => {
    for (const upload of uploads.values()) cancel(upload);
    uploads.clear();
    target.current = null;
  });

  return { add, replaceImage, retry, keepOnly, failed, handOver, placeEach, has, forget, clear,
    draftFile: (chipId: string) => uploads.get(chipId)?.file };
}

export function useComposerFileUploads(args: ComposerFileUploadArgs) {
  const latest = useRef(args);
  latest.current = args;
  return useMemo(() => createComposerFileUploads(() => latest.current), []);
}
