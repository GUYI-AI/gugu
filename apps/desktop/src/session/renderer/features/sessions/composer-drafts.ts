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

/**
 * An agent whose first message never went: its words are back in the box and the next send makes another.
 * The outbox can refuse a message it already stored only when the account changes, and that drops the draft with this
 * list (`leaveAccount`): ❌ such a draft kept for the account's return, its words would go twice.
 */
export type UnsentAgent = { projectId: string; sessionId: string };

/** One try of a creation whose computer never answered: its agent may exist, made with these `words` and `files`. `queued`: they went with it. */
export type UnansweredCreation = UnsentAgent & { cardId?: string; words: string | undefined; queued: boolean; files: readonly File[]; createMembers: () => void };

/** What was picked in the box for the task being written. */
type DraftPicks = Pick<ComposerDraft, 'sessionView' | 'permissionMode' | 'sandbox' | 'folderSelection'>;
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
    sandbox?: boolean;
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
  readonly unsent: UnsentAgent[] = [];
  /** Each try of one agent (one id) nobody answered. */
  readonly unanswered: UnansweredCreation[] = [];
  deliveryError: SessionFailure | null = null;
  handoff: ComposerHandoff | null = null;
  contextSelection: DraftContextSelection | undefined = undefined;
  /** 「终端 | 通用」, the permission and the folder picked in this box: they outlive the page like the words, so a failed send keeps them. */
  sessionView: SessionView | null = null;
  permissionMode: GuguPermissionMode | null = null;
  /** Null = not touched: off. */
  sandbox: boolean | null = null;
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
      unsent: false,
      unanswered: false,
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
    this.deliveryError = null;
    if (this.handoff?.sendWhenReady) this.handoff = { ...this.handoff, sendWhenReady: false };
  }
  setPending(pending: ComposerAttachmentDraft['pending']): void {
    this.pending = pending;
    if (pending.length) this.holdCardSend();
    this.deliveryError = null;
  }
  setCreating(creating: boolean): void { this.creating = creating; }
  setDeliveryError(error: SessionFailure | null): void { this.deliveryError = error; }
  setHandoff(handoff: ComposerHandoff | null): void { this.handoff = handoff; }
  setContextSelection(selection: DraftContextSelection): void { this.contextSelection = selection; }
  setSessionView(view: SessionView): void { this.sessionView = view; }
  setPermissionMode(mode: GuguPermissionMode): void { this.permissionMode = mode; }
  setSandbox(on: boolean): void { this.sandbox = on; }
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
    if (this.sandbox === sent.sandbox) this.sandbox = null;
    if (this.folderSelection === sent.folderSelection) this.folderSelection = undefined;
    this.cardFiles.clear();
  }

  get picks(): DraftPicks {
    return { sessionView: this.sessionView, permissionMode: this.permissionMode, sandbox: this.sandbox, folderSelection: this.folderSelection };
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
    this.completeHandoff(submitted.picks);
  }
}

const drafts = observable.map<string, ComposerDraft>({}, { deep: false });
/** The drafts of the accounts not shown now. */
const away = new Map<string, ReadonlyMap<string, ComposerDraft>>();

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
    draft.setDeliveryError(null);
    drafts.delete(key);
  }),
  /**
   * The account's page went away: nothing typed or attached under it is shown to the next one. While it is signed in it has
   * its own again when it is shown again, but for what was being sent. `account` null: it signed out.
   */
  leaveAccount: action((account: string | null): void => {
    const staying = new Map([...drafts].filter(([, draft]) => account !== null && !draft.creating && !draft.unsent.length && !draft.unanswered.length));
    for (const [key, draft] of staying) {
      if (draft.handoff) draft.setHandoff({ ...draft.handoff, sendWhenReady: false });
      drafts.delete(key);
    }
    for (const key of [...drafts.keys()]) composerDrafts.discard(key);
    if (account !== null) away.set(account, staying);
  }),
  returnTo: action((account: string | null): void => {
    for (const [key, draft] of away.get(account ?? '') ?? []) drafts.set(key, draft);
    away.delete(account ?? '');
  }),
  /** It signed out while its page was away. */
  forgetAccount: action((account: string): void => {
    const kept = [...away.get(account)?.keys() ?? []];
    composerDrafts.returnTo(account);
    for (const key of kept) composerDrafts.discard(key);
  }),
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
    if (!source || destination && (destination.prompt || destination.pending.length || destination.creating || destination.unsent.length || destination.unanswered.length)) return;
    drafts.set(to, source);
    drafts.delete(from);
  }),
};
