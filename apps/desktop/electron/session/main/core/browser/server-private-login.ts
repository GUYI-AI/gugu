import { assertCredentialWebsite } from '../../../../foundation/credential-website';
import { pageFillScript } from '../../../../foundation/page-fill-script';

/**
 * A password login on a Gugu server (#2481 「本机送」): the person's desktop sent this one account and password,
 * sealed to this server. They are typed into a page in a browser context of its own (its own cookies, storage and
 * workers), which no task page shares and no Agent lease can reach: the page protocol lent to Agents refuses
 * `Target.*` by target and never auto-attaches to pages. Network is pinned to the site; the one request that may
 * carry a body is the form's own submission. Afterwards only the site's cookies move to the account's normal
 * context, where the Agent's page is, and the private context is disposed.
 */
type Send = (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>;
type CdpEvent = { method?: string; params?: Record<string, unknown>; sessionId?: string };
interface CdpEvents {
  on(event: 'event', listener: (message: CdpEvent) => void): unknown;
  removeListener(event: 'event', listener: (message: CdpEvent) => void): unknown;
}
/** CSS selectors of the two inputs. */
interface LoginSelection { account: string; password: string }
export interface PrivateLoginInput {
  url: string; origin: string; selection: LoginSelection; account: string; password: string; signal: AbortSignal;
  /** Tests only: a local site that is not https. */
  website?: (url: string, origin: string) => void;
  timeouts?: { loadMs?: number; appearMs?: number; confirmMs?: number };
}
type PrivateLoginStatus = 'submitted_unconfirmed' | 'person_interaction_required' | 'not_filled';
/** `error`: why nothing was filled in, for the Agent. `person`: they can still sign in on this page themselves. */
export interface PrivateLoginOutcome { status: PrivateLoginStatus; cookies: number; error?: string; person?: boolean }

type Paused = { requestId: string; request: { url: string; method: string; postData?: string; hasPostData?: boolean };
  resourceType?: string; frameId?: string; redirectedRequestId?: string };

/** What the pinned network lets through. Pure: the tests drive it without a browser. */
function privateLoginRequestAllowed(paused: Paused, state: { mainFrame: string | null; submission: string | null; submitted: boolean },
  website: (url: string, origin: string) => void, origin: string): { allow: boolean; submits?: boolean } {
  try { website(paused.request.url, origin); } catch { return { allow: false }; }
  // A page of another frame inside the login page could watch the typing.
  if (paused.resourceType === 'Document' && state.mainFrame && paused.frameId !== state.mainFrame) return { allow: false };
  const body = !!paused.request.hasPostData || !!paused.request.postData || !['GET', 'HEAD', 'OPTIONS'].includes(paused.request.method);
  if (!body) return { allow: true };
  // One body: the form's own submission, once (a 307/308 replay of it is a second body).
  if (state.submitted || !state.submission || paused.request.method !== 'POST' || paused.resourceType !== 'Document'
    || paused.frameId !== state.mainFrame || paused.request.url !== state.submission) return { allow: false };
  return { allow: true, submits: true };
}

/** The form the browser itself puts the password input in, and where it posts. Read in the same isolated world as the fill, and past
 * the page's own inputs: one named `action` or `method` answers `form.action` in place of the form. */
const FORM = `function (account, password) {
  const form = document.querySelector(password).form;
  if (!form) return { error: 'none' };
  const own = name => Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, name).get.call(form);
  return document.querySelector(account).form === form ? { action: own('action'), method: own('method').toUpperCase() } : { error: 'apart' };
}`;
const SUBMIT = `function (password) { HTMLFormElement.prototype.requestSubmit.call(document.querySelector(password).form); }`;
const PERSON = 'Open the page in your browser and ask the person to sign in there themselves; do not retry, and never ask for the password in chat.';
const NOT_FILLED = {
  unseen: `Nothing was filled in: an input you named cannot be seen on the page at url (transparent, or out of reach). ${PERSON}`,
  several: `Nothing was filled in: the form of this page has more than one password input, and it is unclear what goes where. ${PERSON}`,
  inputs: 'Nothing was filled in: each into must match exactly one visible, editable input on the page at url (not inside an embedded page), and 密码 a password input.',
  none: 'Nothing was filled in: the password input of this page is not in a form, and a Gugu server cannot sign in on such pages yet. Tell the person; do not retry.',
  apart: 'Nothing was filled in: the account and password inputs are not in the same form.',
  post: 'Nothing was filled in: the form of this page does not post to its own website.',
} as const;
const STATE = `({ url: location.href, passwords: document.querySelectorAll('input[type=password]').length })`;

const FILL = pageFillScript.toString();
type InPage = <T>(functionDeclaration: string, ...args: unknown[]) => Promise<T | undefined>;
/** Types the two values into the page's form once it is clear what goes where, and says where that form posts; else why nothing was typed. */
async function fillForm(inPage: InPage, input: PrivateLoginInput, website: (url: string, origin: string) => void): Promise<{ action: string } | { why: keyof typeof NOT_FILLED }> {
  const { account, password } = input.selection;
  const look = () => inPage<{ documentId: string; passwordInputs: boolean[]; unseen?: undefined } | { unseen: true } | null>(FILL, 'review', [account, password]);
  let review = await look();
  // A page that has just loaded may still be fading in.
  for (const until = Date.now() + (input.timeouts?.appearMs ?? 3_000); review?.unseen && Date.now() < until; review = await look()) await new Promise(resolve => setTimeout(resolve, 200));
  if (review?.unseen) return { why: 'unseen' };
  if (!review?.passwordInputs[1]) return { why: 'inputs' };
  const form = await inPage<{ action: string; method: string } | { error: 'none' | 'apart' }>(FORM, account, password);
  if (!form || 'error' in form) return { why: form?.error ?? 'inputs' };
  try { website(form.action, input.origin); } catch { return { why: 'post' }; }
  if (form.method !== 'POST') return { why: 'post' };
  if ((await inPage<{ passwords: number }>(FILL, 'passwords', [password]))?.passwords !== 1) return { why: 'several' };
  // The page may have changed since: an input gone from sight now is not filled in, and nothing is submitted.
  const filled = await inPage<{ filled?: boolean; unseen?: boolean } | null>(FILL, 'fill', [account, password], [input.account, input.password], review.documentId);
  if (filled?.filled === true) return form;
  return { why: filled?.unseen ? 'unseen' : 'inputs' };
}

export async function runPrivateLogin(send: Send, events: CdpEvents, input: PrivateLoginInput): Promise<PrivateLoginOutcome> {
  const website = input.website ?? assertCredentialWebsite;
  website(input.url, input.origin);
  const { signal } = input;
  signal.throwIfAborted();
  const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true }) as { browserContextId: string };
  const state = { mainFrame: null as string | null, submission: null as string | null, submitted: false, navigatedAfterSubmit: false };
  let session: string | undefined, loaded: (() => void) | undefined;
  const listener = (message: CdpEvent) => {
    if (!session || message.sessionId !== session) return;
    const params = message.params ?? {};
    if (message.method === 'Fetch.requestPaused') {
      const paused = params as unknown as Paused;
      const verdict = privateLoginRequestAllowed(paused, state, website, input.origin);
      if (verdict.submits) state.submitted = true;
      void (verdict.allow ? send('Fetch.continueRequest', { requestId: paused.requestId }, session)
        : send('Fetch.failRequest', { requestId: paused.requestId, errorReason: 'BlockedByClient' }, session)).catch(() => {});
    } else if (message.method === 'Page.frameNavigated') {
      const frame = params.frame as { id: string; parentId?: string } | undefined;
      if (frame && !frame.parentId && state.submitted) state.navigatedAfterSubmit = true;
    } else if (message.method === 'Page.loadEventFired') loaded?.();
  };
  events.on('event', listener);
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId }) as { targetId: string };
    session = (await send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string }).sessionId;
    await send('Page.enable', {}, session);
    const tree = await send('Page.getFrameTree', {}, session) as { frameTree: { frame: { id: string } } };
    state.mainFrame = tree.frameTree.frame.id;
    await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, session);
    signal.throwIfAborted();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = new Promise<void>((resolve, reject) => {
      loaded = resolve;
      timer = setTimeout(() => reject(new Error('private_login_load_timeout')), input.timeouts?.loadMs ?? 45_000);
    });
    load.catch(() => {});
    try { await send('Page.navigate', { url: input.url }, session); await load; } finally { clearTimeout(timer); }
    signal.throwIfAborted();
    const evaluate = async <T>(expression: string) =>
      (await send('Runtime.evaluate', { expression, returnByValue: true }, session) as { result: { value: T } }).result.value;
    // Everything until the submission happens in this one world: a navigation ends it, and with it the login.
    const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: state.mainFrame, worldName: 'gugu-password-fill' }, session) as { executionContextId: number };
    const inPage = async <T>(functionDeclaration: string, ...args: unknown[]) => (await send('Runtime.callFunctionOn',
      { executionContextId, functionDeclaration, arguments: args.map(value => ({ value })), returnByValue: true }, session) as { result: { value?: T } }).result.value;
    website(await inPage<string>('function () { return location.href; }') ?? '', input.origin);
    const form = await fillForm(inPage, input, website);
    if ('why' in form) return { status: 'not_filled', cookies: 0, error: NOT_FILLED[form.why], ...(form.why === 'unseen' || form.why === 'several' ? { person: true } : {}) };
    state.submission = form.action;
    signal.throwIfAborted();
    await inPage(SUBMIT, input.selection.password);
    const until = Date.now() + (input.timeouts?.confirmMs ?? 30_000);
    let status: PrivateLoginStatus = 'person_interaction_required';
    while (Date.now() < until) {
      signal.throwIfAborted();
      await new Promise(resolve => setTimeout(resolve, 200));
      if (!state.navigatedAfterSubmit) continue;
      const now = await evaluate<{ url: string; passwords: number }>(STATE).catch(() => null);
      if (now && now.passwords === 0) { website(now.url, input.origin); status = 'submitted_unconfirmed'; break; }
    }
    if (status !== 'submitted_unconfirmed') return { status, cookies: 0 };
    // Only this site's cookies move; the private context's storage and workers stay behind and are disposed.
    const host = new URL(input.origin).hostname;
    const { cookies } = await send('Storage.getCookies', { browserContextId }) as { cookies: Array<Record<string, unknown> & { domain: string }> };
    const own = cookies.filter(cookie => { const domain = cookie.domain.replace(/^\./, ''); return host === domain || host.endsWith(`.${domain}`); });
    if (own.length) await send('Storage.setCookies', { cookies: own.map(cookieParam) });
    return { status, cookies: own.length };
  } finally {
    events.removeListener('event', listener);
    await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
  }
}

function cookieParam(cookie: Record<string, unknown>): Record<string, unknown> {
  const keep = ['name', 'value', 'domain', 'path', 'secure', 'httpOnly', 'sameSite', 'priority', 'sourceScheme', 'sourcePort', 'partitionKey'];
  const param: Record<string, unknown> = Object.fromEntries(keep.filter(key => cookie[key] !== undefined).map(key => [key, cookie[key]]));
  if (cookie.session !== true && typeof cookie.expires === 'number' && cookie.expires > 0) param.expires = cookie.expires;
  return param;
}
