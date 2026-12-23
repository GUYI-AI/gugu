import { accountProcessHome } from '@/lib/devices/accountProcessHome';
import { getRendererSession } from '@/lib/sessionPublication';
import { rpcOn } from '@renderer/lib/ipc';
import type { AppWorkspaceRequest } from '@shared/extensions/host-actions';

/** A window request is for the account that issued it, never the next occupant of the same window. */
export async function accountWorkspace(params: unknown) {
  const request = params as AppWorkspaceRequest;
  const home = accountProcessHome.home();
  if (!home || !request || home.accountId !== request.accountId || getRendererSession()?.user.id !== home.accountId) {
    throw new Error('This workspace is not on the active account');
  }
  const result = await rpcOn(null).sessionTimeline.accountAppWorkspace(request);
  if (accountProcessHome.home() !== home || getRendererSession()?.user.id !== home.accountId) {
    throw new Error('The account changed while opening the workspace');
  }
  return result;
}
