import type { VersionedSettingsTableClient } from '@gugu/core/cloud/userSettings';
import type { FileRef, ResolvedFile } from '@gugu/core/shared/fileResolver';
import type { ChatFileRef, FilesPlatform } from '@shared/extensions/app-files-core';

type AccessTokenReader = () => Promise<string | null>;

let readAccessToken: AccessTokenReader | null = null;
let readAccountUserId: (() => string | null) | null = null;
type SettingsClientFactory = (accessToken: string) => VersionedSettingsTableClient;
let settingsClient: SettingsClientFactory | null = null;
type AccountFileResolver = (ref: FileRef | ChatFileRef, actor?: string | null, options?: Parameters<NonNullable<FilesPlatform['resolveFile']>>[2]) => Promise<ResolvedFile | null>;
let fileResolver: AccountFileResolver | undefined;
let publishFile: NonNullable<FilesPlatform['publishFile']> | undefined;
type ForgetFile = NonNullable<FilesPlatform['forgetFile']>;
let forgetFile: ForgetFile | undefined;
type UploadKept = NonNullable<FilesPlatform['uploadKept']>;
let uploadKept: UploadKept | undefined;
export const setAccountFileResolver = (resolve: AccountFileResolver, publish?: NonNullable<FilesPlatform['publishFile']>, forget?: ForgetFile, upload?: UploadKept) => { fileResolver = resolve; publishFile = publish; forgetFile = forget; uploadKept = upload; };
export const uploadAccountKeptFile: UploadKept = (itemId, actorId) => { if (!uploadKept) throw new Error('Account file resolver is not installed'); return uploadKept(itemId, actorId); };
export const forgetAccountFile: ForgetFile = async (itemId) => forgetFile?.(itemId);
export const publishAccountFile: NonNullable<FilesPlatform['publishFile']> = (...args) => { if (!publishFile) throw new Error('Account file publisher is not installed'); return publishFile(...args); };
export const resolveAccountFile: AccountFileResolver = (ref, actor, options) => {
  if (!fileResolver) throw new Error('Account file resolver is not installed');
  return fileResolver(ref, actor, options);
};

/**
 * 主进程在启动时把「怎么拿当前账号的令牌」交进来。
 *
 * 为什么要注入而不是自己去取:GoTrue 的会话本体在渲染进程里(见 runtime-auth-provider.ts),
 * 主进程只能问它。会话页这一侧不该自己再造一条问法 —— 两条问法就会有两种「没登录」的判断。
 */
export function setAccountAccessTokenReader(reader: AccessTokenReader, client: SettingsClientFactory, userId: () => string | null): void {
  readAccessToken = reader;
  settingsClient = client;
  readAccountUserId = userId;
}

/** The signed-in account's user id, from the same source as its token. null = not signed in, or not wired yet. */
export function currentAccountUserId(): string | null {
  return readAccountUserId ? readAccountUserId() : null;
}

/** The account's settings table, through the main process's one cloud client factory (its answers are observed there). */
export function accountSettingsClient(accessToken: string): VersionedSettingsTableClient {
  if (!settingsClient) throw new Error('Account settings client is not installed');
  return settingsClient(accessToken);
}

/**
 * The same reader, for every session-page consumer of the account's token (the App file sync relay,
 * App files, sends). One way of asking, one notion of "not signed in". `null` = not signed in, or not wired yet.
 */
export async function currentAccountAccessToken(): Promise<string | null> {
  return readAccessToken ? await readAccessToken() : null;
}
