import { z } from 'zod';
import { isValidExtensionId } from '@shared/extensions/manifest';
import { placeLink } from '@shared/extensions/file-openers';
import { windowAppSelection } from './apps-root';
import { deliverToApp, deliverToAppPages, deliverToChatFilePage } from './app-surface-events';

const id = z.string().min(1);
const appId = id.refine(isValidExtensionId);
const fields = z.record(z.string(), z.string());
const file = { appId, tabKind: id, at: fields };
const link = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('chatFile'), ...file, chatId: id, itemId: id }),
  z.object({ kind: z.literal('sessionFile'), ...file, sessionId: id, filePath: id }),
  z.object({
    kind: z.literal('app'), appId, tab: id, path: z.string(), query: fields,
    opened: z.union([z.literal('own'), z.object({ chat: id }), z.object({ session: id })]),
  }),
]);

type Link = z.infer<typeof link>;
type Selection = ReturnType<typeof windowAppSelection>;
let remote: ((input: unknown) => Promise<unknown>) | undefined;

export function setAppLinkWindow(call: (input: unknown) => Promise<unknown>): void {
  remote = call;
}

const eventOf = ({ tab, path, query }: Extract<Link, { kind: 'app' }>) =>
  ({ type: 'link' as const, tab, path, query, file: null });

function check(selection: Selection) {
  if (selection !== windowAppSelection()) throw new Error('Account changed while delivering an App link');
}

/** Only the window knows which file a page shows and which page is still opening. */
async function deliver(input: Link, selection: Selection): Promise<void> {
  if (input.kind === 'app') {
    deliverToAppPages(input.appId, eventOf(input), input.opened);
    return;
  }
  if (!input.tabKind.startsWith(input.appId + '.') || input.tabKind === input.appId + '.') throw new Error('Invalid App file tab');
  const candidate = { extensionId: input.appId, tabKind: input.tabKind };
  if (input.kind === 'chatFile') {
    deliverToChatFilePage(input.appId, placeLink(candidate, input.at, input.itemId), input.chatId, input.itemId);
    return;
  }
  const { deliverToSessionFilePage } = await import('./app-bridge');
  check(selection);
  await deliverToSessionFilePage(candidate, input.at, input.sessionId, input.filePath);
  check(selection);
}

export async function answerAppLink(input: unknown, account: string): Promise<unknown> {
  const selection = windowAppSelection();
  if (!selection || !account || selection.accountId !== account) throw new Error('This window is not showing that account');
  await deliver(link.parse(input), selection);
  check(selection);
  return true;
}

/** Only a gugu link is also for the background. Notification clicks have their own single delivery path. */
export async function sendAppLink(input: Link): Promise<void> {
  if (input.kind === 'app') deliverToApp(input.appId, eventOf(input), null);
  if (!remote) return deliver(input, windowAppSelection());
  if (await remote(input) !== true) throw new Error('The window did not acknowledge the App link');
}
