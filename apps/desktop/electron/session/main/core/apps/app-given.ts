import { userIdFromSupabaseAccessToken } from '@gugu/core';
import { createBearerSupabaseClient } from '@gugu/core/cloud/bearerSupabaseClient';
import { appsService } from '@main/core/apps/apps-root';
import { appIdentityOf, appKey, type AppIdentity } from '@shared/extensions/app-identity';
import { enablementChatOf, readEnablements, setEnablement } from '@shared/extensions/app-enablements-core';
import { currentAccountAccessToken, log } from '../session-extension-services';
import { givesAgentTools, hereGives, isHerePlace, placesOfChats, type PlaceChat, type PlaceIdentity } from '@shared/extensions/app-places';
import { HERE_ALL, type EnablePlace, type InstallGrant } from '@shared/extensions/host-actions';
import type { ExtensionManifest } from '@shared/extensions/manifest';

/**
 * D-30 「给哪些 agent」, two layers (App architecture §4, owner 10-27): this computer's half is kept with the install
 * (`givenHere`: every agent here, or not); a chat's is the person's own row (`chat.app_enablements`), named on the App's row
 * in 「App」 only, one change at a time (`changeAppPlaces`). An install writes this computer's half alone (`recordInstallGrant`):
 * a first install here gives every agent here, one installed already keeps what it gives; an agent installing for a chat
 * adds that one row. Nothing here is read by an App's verbs (125 10-05).
 */

async function me(): Promise<{ token: string; userId: string }> {
  const token = await currentAccountAccessToken();
  const userId = token ? userIdFromSupabaseAccessToken(token) : null;
  if (!token || !userId) throw new Error('Not signed in, so which agents get an App cannot be read or changed');
  return { token, userId };
}

/**
 * The person's chats as the chat list draws them (their groups, their private chats, the topics grown out of them), each
 * private chat's other one and who is an agent of theirs (`agentOf`): one list read (my_list, with its people), and the
 * groups' rosters only to count them (list_rosters). A whole answer is required of both (@@@no-body-is-not-gone).
 */
async function placeChats(token: string): Promise<{ chats: PlaceChat[]; identities: Record<string, PlaceIdentity> }> {
  const chat = createBearerSupabaseClient(token, 'chat');
  type Row = { id: string; kind: PlaceChat['kind']; status: PlaceChat['status']; name?: string; avatar_url?: string; source_chat_id?: string; peer_user_id?: string; preview?: { created_at: string } };
  type Person = { id: string; display_name?: string; avatar?: string; type?: string; owner_user_id?: string };
  const [list, rosters] = await Promise.all([chat.rpc('my_list', {}), chat.rpc('list_rosters', {})]);
  if (list.error) throw new Error(list.error.message);
  if (rosters.error) throw new Error(rosters.error.message);
  const answer = list.data as { rows?: Row[]; people?: Person[]; complete?: boolean } | null;
  const rooms = rosters.data as { rooms?: Array<{ chat_id: string; seats: unknown[] }>; complete?: boolean } | null;
  if (answer?.complete !== true || !answer.rows || !answer.people) throw new Error('my_list answered without a whole list');
  if (rooms?.complete !== true || !rooms.rooms) throw new Error('list_rosters answered without whole rooms');
  const counts = new Map(rooms.rooms.map((room) => [room.chat_id, room.seats.length]));
  const chats: PlaceChat[] = answer.rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status,
    name: row.name ?? '',
    avatar: row.avatar_url ?? null,
    member_count: counts.get(row.id) ?? 0,
    last_message_at: row.preview?.created_at ?? null,
    source_chat_id: row.source_chat_id ?? null,
    peer_user_id: row.peer_user_id ?? null,
  }));
  const identities: Record<string, PlaceIdentity> = {};
  for (const person of answer.people) {
    identities[person.id] = { display_name: person.display_name ?? person.id.slice(0, 8), avatar: person.avatar ?? null, agentOf: person.type === 'agent' ? person.owner_user_id ?? null : null };
  }
  return { chats, identities };
}

/** The places an App can be given at on its row in 「App」, ticked where it is given now (none recorded here: every agent). */
export async function appPlaces(appId: string): Promise<EnablePlace[]> {
  const { token, userId } = await me();
  const identity = appsService().identityOf(appId);
  const on = new Set<string>(identity ? hereGivenOf(identity) : [HERE_ALL]);
  if (identity) for (const row of await readEnablements(token, userId)) if (appKey(row.app) === appKey(identity)) on.add(row.chatId);
  const { chats, identities } = await placeChats(token);
  return placesOfChats(chats, identities, { me: userId, enabled: on, here: true });
}

/** This computer's places for an App; none recorded (installed before anyone chose) is every agent here (`hereGives`). */
function hereGivenOf(identity: AppIdentity): string[] {
  return appsService().givenHere(identity) ?? [HERE_ALL];
}

/**
 * What installing an App gives here, only for an App giving agents tools (125 10-05): a first install here, every agent here;
 * an install again for a chat (an agent's app_install with chat_id, a card's install; a topic goes by the chat it grew out of)
 * where this computer does not give every agent already and the chat is not given yet, that chat. Anything else changes
 * nothing — null, and the sheet says nothing about agents. Only that last case reads the account: a first install works offline.
 */
export async function installGrant(
  manifest: Pick<ExtensionManifest, 'permissions' | 'contributes'>,
  firstInstall: boolean,
  chatId: string | undefined,
  identity: AppIdentity | null,
): Promise<InstallGrant | null> {
  if (!givesAgentTools(manifest)) return null;
  if (firstInstall) return { first: true };
  if (!identity || !chatId || hereGives(hereGivenOf(identity))) return null;
  const { token, userId } = await me();
  const chat = await enablementChatOf(token, chatId);
  if (!chat) return null;
  const given = (await readEnablements(token, userId, [chat.id])).some((row) => appKey(row.app) === appKey(identity));
  return given ? null : { first: false, chat };
}

/**
 * After the install landed: what it gives (`installGrant`) is written — every agent here for a first install, the chat's row
 * for one asked for a chat. Nothing else is written, so an install never takes away what another computer or the App page gave.
 * The chat's row is the account's, written over the network: when that fails the App is installed all the same (this computer's
 * half is what decides here), never a failed install that can no longer be retried as a first one — and that chat is handed
 * back, for the person and the agent to be told it was not given it (null: nothing was left out).
 */
export async function recordInstallGrant(appId: string, grant: InstallGrant | null): Promise<{ id: string; name: string } | null> {
  if (!grant) return null;
  const identity = appsService().identityOf(appId);
  if (!identity) return null;
  if (grant.first) {
    appsService().setGivenHere(identity, [HERE_ALL]);
    return null;
  }
  try {
    const { token, userId } = await me();
    await setEnablement(token, userId, grant.chat.id, identity, true);
    return null;
  } catch (error) {
    log.warn({ extensionId: appId, chatId: grant.chat.id, error: error instanceof Error ? error.message : String(error) }, 'installed, but the chat it was asked for was not given it');
    return grant.chat;
  }
}

/** Which App an install from this computer's own sheet records: the market's is gugu's, a folder's the account installing it. */
export async function ownInstallIdentity(manifestId: string, origin: 'market' | 'folder'): Promise<AppIdentity | null> {
  const publisher = origin === 'folder' ? await (await import('./app-files')).folderPublisher() : null;
  return appIdentityOf({ manifest: { id: manifestId }, origin, publisher });
}

/**
 * I10 Uninstalled from the last of the person's computers: the account's rows for it go too — nothing is left giving it, and a
 * later install starts as a first one. Read before the uninstall (the identity is the install's). A failure is logged: the rows
 * then stay, harmless where nothing has the App.
 */
export async function forgetAccountGrants(identity: AppIdentity): Promise<void> {
  try {
    const { token, userId } = await me();
    const rows = (await readEnablements(token, userId)).filter((row) => appKey(row.app) === appKey(identity));
    for (const row of rows) await setEnablement(token, userId, row.chatId, identity, false);
  } catch (error) {
    log.warn({ app: appKey(identity), error: error instanceof Error ? error.message : String(error) }, 'uninstalled everywhere, but its grants in chats were not cleared');
  }
}

/**
 * The person changes who gets an App on its row in 「App」: each change on its own — this computer's every agent on or off,
 * one chat's row added or removed. Never the whole set written back, so what another computer (or another sheet still open)
 * changed meanwhile stays (architecture I9).
 */
export async function changeAppPlaces(appId: string, changes: readonly { id: string; on: boolean }[]): Promise<void> {
  const identity = appsService().identityOf(appId);
  if (!identity) throw new Error(`App ${appId} has no publisher on record here: install it again to choose which agents get it`);
  const here = changes.filter((change) => isHerePlace(change.id));
  if (here.length) appsService().setGivenHere(identity, here.at(-1)!.on ? [HERE_ALL] : []);
  const chats = changes.filter((change) => !isHerePlace(change.id));
  if (!chats.length) return;
  const { token, userId } = await me();
  for (const change of chats) await setEnablement(token, userId, change.id, identity, change.on);
}
