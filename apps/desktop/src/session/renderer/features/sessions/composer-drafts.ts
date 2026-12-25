// 新建框(新建会话页、项目页)写了一半的首句,按创建目标暂存在渲染进程内存:
// 页面卸载(切去某条会话、换机器整棵重挂)再回来还在;提交时交给请求,失败归还;不落盘。
// 已开会话的草稿不在这里 —— 那一份跟着会话走(AcpChatStore → runtime 会话格)。
import type { ComposerAttachmentDraft } from './composer-attachment-draft';
import { action, makeAutoObservable, observable } from 'mobx';
import type { LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines';
import type { SessionFailure } from './stores/session-failure';
import type { GuguPermissionMode } from '@gugu/session-core/acp/client';
import type { SessionView } from '@shared/core/sessions/sessions';
import type { SessionContextChoice } from '@shared/core/sessions/session-config';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import type { ComposerFolder } from './composer-device-folder-pickers';

export interface PendingCreationMessage {
  projectId: string;
  sessionId: string;
  prompt: string;
  text: string;
}

/** What was picked in the box for the task being written. */
type DraftPicks = Pick<ComposerDraft, 'sessionView' | 'permissionMode' | 'folderSelection'>;
export type SubmittedComposerDraft = ComposerAttachmentDraft & { prompt: string; picks: DraftPicks };
export type DraftContextSelection = { provider: AgentProviderId | null; choice: SessionContextChoice };

/**
 * #2569 A first turn handed over from another box: the person already pressed send there (the expert team box, before
 * its new group existed). It carries context the agent gets and the person does not see, and what was picked in that box.
 * Kept until the task exists, so a retry carries it too.
 */
type ComposerHandoff = {
  hiddenContext: string;
  /** What that box had picked, so this one opens with the same (its provider is remembered the usual way). Absent: a press on this box's own page (a first-screen example). */
  picked?: {
    provider: AgentProviderId;
    model: string | null;
    platformModel: string | null;
    effort: string | null;
    permissionMode: GuguPermissionMode;
    sessionView: SessionView;
  };
  /** Send it as soon as this box can. Cleared on the first attempt and when the person edits the words. */
  sendWhenReady: boolean;
  /** What a first-screen card put in the box: these words are not the person's typing. */
  words?: string;
  /** The data files a card on the phone put in with its words. */
  files?: readonly File[];
};

/** The unsubmitted input and the existing creation lifecycle follow the draft, not its page. */
export class ComposerDraft {
  prompt = '';
  pending: ComposerAttachmentDraft['pending'] = [];
  creating = false;
  failedCreationInput: string | null = null;
  attachmentRevision = 0;
  pendingMessage: PendingCreationMessage | null = null;
  deliveryError: SessionFailure | null = null;
  handoff: ComposerHandoff | null = null;
  contextSelection: DraftContextSelection | undefined = undefined;
  /** 「终端 | 通用」, the permission and the folder picked in this box: they outlive the page like the words, so a failed send keeps them. */
  sessionView: SessionView | null = null;
  permissionMode: GuguPermissionMode | null = null;
  folderSelection: { deviceId: string | null; folder: ComposerFolder | null } | undefined = undefined;
  /**
   * The files a first turn landing as a card put into a chat's folder, by chat id, then by file: kept across a creation
   * that failed, so the next send places only the files not in that chat yet (❌ these again).
   */
  private readonly cardFiles = new Map<string, Map<File, LinkedFolderFile>>();

  constructor() {
    makeAutoObservable<ComposerDraft, 'cardFiles'>(this, {
      cardFiles: false,
      pending: observable.ref,
      pendingMessage: observable.ref,
      deliveryError: observable.ref,
      handoff: observable.ref,
      contextSelection: observable.ref,
      folderSelection: observable.ref,
    }, { autoBind: true });
  }

  get attachments() { return this.pending.map(({ chip }) => chip); }

  /** Words or files the person put in the box. */
  get hasOwnInput(): boolean {
    return this.pending.some(({ file }) => !file || !this.handoff?.files?.includes(file)) || (this.prompt.trim() !== '' && this.prompt !== this.handoff?.words);
  }
  /** The person is putting a file in: what a first-screen press has on its way is now theirs to send. */
  holdCardSend(): void {
    if (this.handoff && !this.handoff.picked) this.handoff = { ...this.handoff, sendWhenReady: false };
  }
  setPrompt(text: string): void {
    const next = text.trim() ? text : '';
    if (next === this.prompt) return;
    this.prompt = next;
    this.failedCreationInput = null;
    this.deliveryError = null;
    if (this.handoff?.sendWhenReady) this.handoff = { ...this.handoff, sendWhenReady: false };
    this.clearEmptyRetry();
  }
  setPending(pending: ComposerAttachmentDraft['pending']): void {
    if (pending.length !== this.pending.length || pending.some(({ chip, file }, i) =>
      chip.id !== this.pending[i]?.chip.id || file !== this.pending[i]?.file)) {
      this.attachmentRevision++;
      this.failedCreationInput = null;
    }
    this.pending = pending;
    if (pending.length) this.holdCardSend();
    this.deliveryError = null;
    this.clearEmptyRetry();
  }
  setFailedCreationInput(input: string | null): void { this.failedCreationInput = input; }
  setCreating(creating: boolean): void { this.creating = creating; }
  setPendingMessage(message: PendingCreationMessage | null): void { this.pendingMessage = message; }
  setDeliveryError(error: SessionFailure | null): void { this.deliveryError = error; }
  setHandoff(handoff: ComposerHandoff | null): void { this.handoff = handoff; }
  setContextSelection(selection: DraftContextSelection): void { this.contextSelection = selection; }
  setSessionView(view: SessionView): void { this.sessionView = view; }
  setPermissionMode(mode: GuguPermissionMode): void { this.permissionMode = mode; }
  setFolderSelection(selection: ComposerDraft['folderSelection']): void { this.folderSelection = selection; }
  clearSubmittedContextSelection(selection: DraftContextSelection): void {
    if (this.contextSelection === selection) this.contextSelection = undefined;
  }
  /** The files already in this chat's folder for a card; a placement records each one there as it goes in. */
  cardFilesIn(chatId: string): Map<File, LinkedFolderFile> {
    let files = this.cardFiles.get(chatId);
    if (!files) { files = new Map(); this.cardFiles.set(chatId, files); }
    return files;
  }
  /**
   * The task this draft became exists: the handed-over turn, its picks and its card's files went with it. A new box opens
   * on 通用 and on the default folder, which is checked against what is usable now (a picked one is not re-checked).
   * A pick that is no longer the one sent was made for the next task, while this one was being created: it stays.
   */
  completeHandoff(sent: DraftPicks): void {
    this.handoff = null;
    if (this.sessionView === sent.sessionView) this.sessionView = null;
    if (this.permissionMode === sent.permissionMode) this.permissionMode = null;
    if (this.folderSelection === sent.folderSelection) this.folderSelection = undefined;
    this.cardFiles.clear();
  }

  get picks(): DraftPicks {
    return { sessionView: this.sessionView, permissionMode: this.permissionMode, folderSelection: this.folderSelection };
  }

  private clearEmptyRetry(): void {
    if (!this.creating && !this.prompt && !this.pending.length) this.pendingMessage = null;
  }

  take(): SubmittedComposerDraft {
    const submitted = { prompt: this.prompt, pending: this.pending, picks: this.picks };
    this.prompt = '';
    this.pending = [];
    return submitted;
  }

  restore(submitted: SubmittedComposerDraft, withFiles: boolean): void {
    this.prompt = [submitted.prompt, this.prompt].filter(Boolean).join('\n');
    if (withFiles) this.pending = [...submitted.pending, ...this.pending];
  }

  /** Undo only what restore put back. Editing a chip can replace its wrapper, and a new file can reuse its id. */
  confirmRestored(submitted: SubmittedComposerDraft): void {
    if (this.prompt === submitted.prompt) this.setPrompt('');
    else if (this.prompt.startsWith(submitted.prompt + '\n')) this.setPrompt(this.prompt.slice(submitted.prompt.length + 1));
    const files = new Map(submitted.pending.map(({ chip, file }) => [chip.id, file]));
    this.setPending(this.pending.filter(({ chip, file }) => {
      if (files.get(chip.id) !== file) return true;
      if (chip.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(chip.previewUrl);
      return false;
    }));
    this.failedCreationInput = null;
    this.completeHandoff(submitted.picks);
  }
}

const drafts = observable.map<string, ComposerDraft>({}, { deep: false });

/** 新建会话页(home / new-task 两个视图、手机全屏新建)共用一格:换机器、换项目都带着走。 */
export const NEW_SESSION_DRAFT_KEY = 'new-session';

const forKey = action((key: string): ComposerDraft => {
  let draft = drafts.get(key);
  if (!draft) { draft = new ComposerDraft(); drafts.set(key, draft); }
  return draft;
});

export const composerDrafts = {
  forKey,
  has: (draft: ComposerDraft): boolean => [...drafts.values()].includes(draft),
  discard: action((key: string): void => {
    const draft = drafts.get(key);
    if (!draft) return;
    const discarded = draft.take();
    for (const { chip } of discarded.pending) {
      if (chip.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(chip.previewUrl);
    }
    draft.setPendingMessage(null);
    draft.setDeliveryError(null);
    drafts.delete(key);
  }),
  /** The account's page went away: nothing typed or attached under it is shown to the next one. */
  discardAll(): void {
    for (const key of [...drafts.keys()]) composerDrafts.discard(key);
  },
  get: (key: string): string => drafts.get(key)?.prompt ?? '',
  /** Unsent words or files are in this box. */
  hasInput: (key: string): boolean => Boolean(drafts.get(key)?.prompt || drafts.get(key)?.pending.length),
  /** Whether the draft under this key is being sent; reading it never makes one. */
  creating: (key: string): boolean => drafts.get(key)?.creating ?? false,
  set(key: string, text: string): void { forKey(key).setPrompt(text); },
  /** Move the object itself: a running request keeps the same lock, retry and error destination. */
  moveToEmpty: action((from: string, to: string): void => {
    if (from === to) return;
    const source = drafts.get(from);
    const destination = drafts.get(to);
    if (!source || destination && (destination.prompt || destination.pending.length || destination.creating || destination.pendingMessage)) return;
    drafts.set(to, source);
    drafts.delete(from);
  }),
};
