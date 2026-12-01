import { userIdFromSupabaseAccessToken } from '@gugu/core';
import { currentAccountAccessToken } from '@main/core/extensions/account-token';
import { AppSendError, chatSelectionPills } from '@shared/extensions/app-send-core';

/** The signed-in person, as an App's sends, message reads and cloud channel act (extension-send.ts). */
export async function account(): Promise<{ token: string; userId: string }> {
  const token = await currentAccountAccessToken();
  const userId = token ? userIdFromSupabaseAccessToken(token) : null;
  if (!token || !userId) throw new AppSendError('failed', 'Not signed in');
  return { token, userId };
}

/** A chat folder's file as its pill, read as the person (`chatSelectionPills`, the phone's too): how a selection names it. */
export const chatSelectionPillsForApp = (chatId: string, refs: unknown) => chatSelectionPills({ account }, chatId, refs);
