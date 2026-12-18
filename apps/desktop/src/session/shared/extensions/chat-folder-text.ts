import { AttachmentsError, attachmentRequest, configuredEndpoint } from '@gugu/core/cloud/attachmentsApi';
import type { ChatFileRef } from './app-files-core';
// #7199 一条聊天文件夹(群文件夹 / 私聊文件夹,`chat.workspace_items`)里某个文件此刻的文本。「助理」App 的「今天」页
// 读和助理那条私聊里的 today.json 用。两处读:桌面在主进程(electron/.../extensions/chat-folder-text.ts),
// 手机 / 网页在窗口里(lib/chatFolder.ts)—— 各自交进令牌和库,读法只有这一份。
// 此刻的内容只问 attachments 函数的 file-download(有文件服务的安装由它问文件服务,没有的读那一行的文本),与 App 的
// downloadSource、agent 的 download_file 同一条路;客户端 ❌ 直接问文件服务。

export type ChatFolderText = { itemId: string; updatedAt: string; text: string };

/** 读不到是哪一步:没登录 / 列不出 / attachments 函数不答或拒绝 / 那是存的文件不是文本。 */
type ChatFolderReadKind = 'signed-out' | 'list' | 'attachments' | 'not-text';

export class ChatFolderReadError extends Error {
  constructor(
    readonly kind: ChatFolderReadKind,
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = 'ChatFolderReadError';
  }
}

type ItemRow = { id: string; kind: string; updated_at: string };

interface ChatFolderReadPlatform {
  /** 此刻登录着的令牌;没登录 = null。 */
  token(): Promise<string | null>;
  /** 这条聊天文件夹里叫 filename 的、最近改的那一行(以这个令牌的身份问库)。 */
  find(token: string, ref: ChatFileRef): Promise<{ data: ItemRow[] | null; error: { message: string } | null }>;
}

/**
 * 这条聊天文件夹里叫 `filename` 的那个文件此刻的文本;没有这个文件 = null(还没人写过,❌ 当成读失败)。
 * 同名不止一个时取最近改的那个。读不到就抛 ChatFolderReadError,由看的一方说是哪一步。
 */
export async function readChatFolderTextWith(platform: ChatFolderReadPlatform, ref: ChatFileRef): Promise<ChatFolderText | null> {
  const token = await platform.token();
  if (!token) throw new ChatFolderReadError('signed-out', 'Not signed in');
  const { data, error } = await platform.find(token, ref);
  if (error) throw new ChatFolderReadError('list', error.message);
  const row = (data ?? [])[0];
  if (!row) return null;
  if (row.kind !== 'document') throw new ChatFolderReadError('not-text', `${row.id} is a stored file, not a text document`);
  const text = await readDocumentText(token, row.id, null);
  return { itemId: row.id, updatedAt: row.updated_at, text };
}

/**
 * @@@document-read-budget - how long a document's text is waited for, retries included: a reader (an App's page, the
 * 「今天」 page, a preview) is told `unavailable` after this rather than after the file reads' 90-second retry window.
 */
const DOCUMENT_READ_BUDGET_MS = 10_000;

/**
 * A file-download answer that is not `ready`, said as the status the readers already decide by. The function answers
 * these with HTTP 200 (gugu-supabase file_transfer_download_as). `gone`: deleted, or not this reader's to see (an item
 * reference never says which); `denied`: a member refused the message (#710). `missing` and `expired` cannot happen to a
 * text document (it holds no object); if they do, there is no text to read: not there, as `gone`. Any other (`pending`
 * is a device-kept file's) is no status: a failure, said as such.
 */
const UNREADY_AS_STATUS: ReadonlyMap<string, number> = new Map([['gone', 404], ['missing', 404], ['expired', 404], ['denied', 403]]);

/**
 * A text document's text as it is now, read through the attachments function (`file-download`, the same route as App
 * download, previews and folder reads): it asks the document service where the installation runs one, else answers the
 * row's stored text. `asAgent`: the agent this read works for, as the function's `as`. A refusal keeps its status.
 */
export async function readDocumentText(token: string, itemId: string, asAgent: string | null): Promise<string> {
  const budget = new AbortController();
  const timer = setTimeout(() => budget.abort(new ChatFolderReadError('attachments', `no answer within ${DOCUMENT_READ_BUDGET_MS / 1000} s`)),
    DOCUMENT_READ_BUDGET_MS);
  let answer: { status?: unknown; source?: unknown; text?: unknown } | null;
  try {
    answer = await attachmentRequest(configuredEndpoint(token), 'file-download', {
      ref: { item_id: itemId }, request_id: crypto.randomUUID(), ...(asAgent ? { as: asAgent } : {}),
    }, budget.signal) as typeof answer;
  } catch (cause) {
    if (cause instanceof ChatFolderReadError) throw cause;
    if (cause instanceof AttachmentsError) throw new ChatFolderReadError('attachments', `${cause.code}: ${cause.reason}`, cause.status);
    throw new ChatFolderReadError('attachments', cause instanceof Error ? cause.message : String(cause));
  } finally {
    clearTimeout(timer);
  }
  if (answer?.status !== 'ready') {
    const status = typeof answer?.status === 'string' ? answer.status : String(answer?.status);
    throw new ChatFolderReadError('attachments', `file-download answered ${status}`, UNREADY_AS_STATUS.get(status));
  }
  if (answer.source !== 'live-document' || typeof answer.text !== 'string') throw new ChatFolderReadError('not-text', `${itemId} was not answered as a text document`);
  return answer.text;
}

/** 问库那一句(两处都用 chat schema 的 workspace_items)。 */
export const CHAT_FOLDER_ITEM_COLUMNS = 'id, kind, updated_at';
