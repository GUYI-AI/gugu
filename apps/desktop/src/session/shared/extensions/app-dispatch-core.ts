import { NOT_IN_ANY_CHAT, type AppSpawnAction } from '@gugu/session-core/session-record/contract';
import type { ExtensionCapability } from './manifest';
import { decodeTypedId } from '@gugu/core/shared/typedId.mjs';
import { personId } from './app-runtime-protocol';
import { BINDING_NAME } from './unread-binding';
import { draftAttachmentsOf, type DraftAttachment } from './draft-attachments';

// API 15 sends to members and agents or drafts into a composer. A binding is host-resolved (#1927).
// With no target the person reviews the content and chooses in the host sheet.
// Owner 10-25「全部统一」. API 15 replaces four send/compose/spawn entry points whose capability and routing contracts diverged.
export type DispatchTarget = { chat: string } | { chat: string; member: string } | { agent: string } | { new: true } | { binding: string };

/** What the sheet offers, when the call does not say (`offer`): the rows it shows. */
export const DISPATCH_OFFERS = ['chat', 'agent-in-chat', 'person-in-chat', 'my-agent', 'new-agent'] as const;
export type DispatchOffer = (typeof DISPATCH_OFFERS)[number];

const named = (value: unknown) => value !== undefined && value !== null;
const USER_ID = /^user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Plain coded errors, as bridge-protocol's: this module is read by every host's door (the verb's row), so it carries no client.
function invalid(message: string): never {
  throw Object.assign(new Error(message), { code: 'invalid' as const });
}

/** The calls of before 15, each said where it is now — what an App still calling one is told. */
export const DISPATCH_GONE = {
  compose: 'gugu.compose is gone (apiVersion 15): gugu.dispatch(text, { draft: true, to? | refs? })',
  send: 'gugu.send is gone (apiVersion 15): gugu.dispatch(text, { to: { chat, member } })',
  messageAgent: 'gugu.messageAgent is gone (apiVersion 15): gugu.dispatch(text, { to: { agent } })',
  spawnAgent: 'gugu.spawnAgent is gone (apiVersion 15): gugu.dispatch(prompt, { to: { new: true }, spawn })',
} as const;

/** The target the call names, checked; absent: the person picks. */
function dispatchTargetOf(to: unknown): DispatchTarget | null {
  if (!named(to)) return null;
  const shape = 'to is { chat }, { chat, member }, { agent }, { new: true } or { binding }';
  if (typeof to !== 'object' || Array.isArray(to)) return invalid(shape);
  if (Object.hasOwn(to, 'binding')) {
    const { binding } = to as { binding?: unknown };
    if (Object.keys(to).length !== 1) return invalid('to.binding names the conversation alone: { binding }');
    return typeof binding === 'string' && BINDING_NAME.test(binding) ? { binding } : invalid("to.binding is the name of the App's declared conversation binding");
  }
  const { chat, member, agent, new: create } = to as { chat?: unknown; member?: unknown; agent?: unknown; new?: unknown };
  if (create === true) return Object.keys(to).length === 1 ? { new: true } : invalid(shape);
  if (named(agent)) {
    if (typeof agent !== 'string' || !USER_ID.test(agent)) return invalid("to.agent is an agent's id, user:<uuid>");
    return named(chat) || named(member) ? invalid(shape) : { agent };
  }
  return chatTargetOf(chat, member);
}

function chatTargetOf(chat: unknown, member: unknown): DispatchTarget {
  if (typeof chat !== 'string' || !UUID.test(chat)) return invalid("to.chat is a chat's id, as getContext() gives it");
  if (!named(member)) return { chat };
  if (typeof member !== 'string' || !USER_ID.test(member)) return invalid("to.member is a member's id, user:<uuid> — as gugu.chats.members() gives it");
  return { chat, member };
}

/** Capability for a named delivery or binding. The host picker and ordinary drafts require a gesture. */
export function dispatchNeeds(args: { to?: unknown; draft?: unknown; spawn?: unknown }): ExtensionCapability | null {
  if (named((args.spawn as { device?: unknown } | null)?.device)) return 'agents:control:all-machines';
  // Named by its binding (#1927): the conversation the person chose, which only `chat:draft` may put a draft into.
  if (named(args.to) && typeof args.to === 'object' && Object.hasOwn(args.to, 'binding')) return 'chat:draft';
  if (args.draft === true || !named(args.to) || typeof args.to !== 'object') return null;
  const to = args.to as { member?: unknown; agent?: unknown; new?: unknown };
  if (named(to.member)) return 'chat:relay';
  if (named(to.agent) || to.new === true) return 'agents:control';
  return null;
}

/** Only inside the person's gesture: the sheet (no `to`), and a draft into a composer — a page cannot fill one on its own. */
export function dispatchNeedsGesture(args: { to?: unknown; draft?: unknown }): boolean {
  return args.draft === true || !named(args.to);
}

/** The options as the call gave them, checked against its target: what goes with which target, said where it does not. */
export interface DispatchCall {
  text: string;
  draft: boolean;
  to: DispatchTarget | null;
  refs: unknown;
  images: unknown;
  /** 50: files a binding draft carries, of its folder or the agent's resources (resources-management.ts). */
  attach?: DraftAttachment[];
  visible: boolean;
  delivery?: 'queue' | 'defer';
  key?: string;
  spawn: DispatchSpawn;
  offers: readonly DispatchOffer[] | null;
  /** 85: the agent the sheet ticks to begin with, when it is one of the sheet's rows (`preselectOf`). */
  preselect: string | null;
}

/**
 * The agent a sheet ticks to begin with (`dispatch` 85, `pickAgent` 31): one of the person's agents, `user:<uuid>` or its
 * bare uuid. The sheet ticks it only when it lists it; otherwise nothing is ticked, as without it (DispatchSheet).
 */
function preselectOf(value: unknown): string | null {
  if (!named(value)) return null;
  if (typeof value !== 'string' || !value) invalid('preselect is one of your agents: its user:<uuid>');
  return personId(value.replace(/^user:/, ''));
}

export function dispatchCallOf(args: Record<string, unknown>): DispatchCall {
  if (named(args.about)) invalid('about is gone: name the file in refs — { refs: [{ file }] }');
  const text = String(args.text ?? '').trim();
  const draft = args.draft === true;
  if (named(args.draft) && typeof args.draft !== 'boolean') invalid('draft is true, or absent');
  const to = dispatchTargetOf(args.to);
  checkTextAndDraft(args, text, draft, to);
  checkBindingDraft(args, draft, to);
  const attach = named(args.attach) ? draftAttachmentsOf(args.attach) : undefined;
  checkMessageTarget(args, draft, to);
  checkAgentOptions(args, draft, to);
  const spawn = spawnOf(args.spawn);
  const offers = offersOf(args, to);
  // preselect ticks an agent in the sheet: refused where no sheet opens (a target named, a draft of refs), and where the
  // sheet lists none of the person's agents (`pickInSheet`).
  if (named(args.preselect) && to) invalid('preselect is for gugu\'s sheet: leave out to');
  if (named(args.preselect) && draft && named(args.refs)) invalid('preselect is for gugu\'s sheet: a draft of refs goes into their chat\'s composer, with no sheet');
  return {
    text,
    draft,
    to,
    refs: args.refs,
    images: args.images,
    ...(attach ? { attach } : {}),
    visible: args.visible === true,
    ...(args.delivery === 'queue' || args.delivery === 'defer' ? { delivery: args.delivery } : {}),
    ...(typeof args.key === 'string' ? { key: args.key } : {}),
    spawn,
    offers,
    preselect: preselectOf(args.preselect),
  };
}

function checkTextAndDraft(args: Record<string, unknown>, text: string, draft: boolean, to: DispatchTarget | null): void {
  if (!text && !named(args.refs) && !named(args.attach)) invalid('Say something: text is empty');
  if (named(args.images) && !draft) invalid('images go only into a chat\'s composer: { draft: true }');
  if (draft && to && ('member' in to || 'new' in to)) invalid('A draft goes into a composer: to { chat }, { agent } or { binding }');
}

function checkBindingDraft(args: Record<string, unknown>, draft: boolean, to: DispatchTarget | null): void {
  const binding = to && 'binding' in to;
  if (binding && !draft) invalid('A binding\'s conversation takes only a draft the person sends: { draft: true, to: { binding } }');
  if (binding && (named(args.refs) || named(args.images))) invalid('A draft into a binding\'s conversation carries no refs or images: files of its folder or the agent\'s go in attach');
  if (named(args.attach) && !binding) invalid('attach is for a draft into a binding\'s conversation: { draft: true, to: { binding }, attach }');
}

function checkMessageTarget(args: Record<string, unknown>, draft: boolean, to: DispatchTarget | null): void {
  if (!draft && to && !('member' in to) && !('agent' in to) && !('new' in to)) invalid('A chat as such is told nothing: to { chat, member }, or { draft: true }');
  if (named(args.visible) && args.visible !== true) invalid('visible is true, or absent');
  if (args.visible === true && (draft || (to && !('member' in to)))) invalid('visible is for a member of a chat: to { chat, member }');
}

function checkAgentOptions(args: Record<string, unknown>, draft: boolean, to: DispatchTarget | null): void {
  if (named(args.delivery) && args.delivery !== 'queue' && args.delivery !== 'defer') invalid("delivery is 'queue' or 'defer'");
  if (named(args.key) && (typeof args.key !== 'string' || !args.key)) invalid('key is a non-empty string');
  if ((named(args.delivery) || named(args.key)) && (draft || (to && !('agent' in to)))) invalid('delivery and key are for one of your agents: to { agent }');
  if (named(args.key) && !named(args.delivery)) invalid("key replaces your message still waiting, so it needs delivery: 'queue' or 'defer'");
  if (named(args.spawn) && (draft || (to && !('new' in to)))) invalid('spawn is for a new agent: to { new: true }');
}

function offersOf({ offer }: Record<string, unknown>, to: DispatchTarget | null): DispatchOffer[] | null {
  if (!named(offer)) return null;
  if (!Array.isArray(offer) || !offer.length || offer.some(kind => !DISPATCH_OFFERS.includes(kind as DispatchOffer))) {
    invalid(`offer is a list of ${DISPATCH_OFFERS.join(', ')}`);
  }
  if (to) invalid('offer is what the sheet shows: only without to');
  return offer as DispatchOffer[];
}

/** The words a new agent is started on (`session_spawn`'s), each said wrong where it is: never a field quietly dropped. */
export type DispatchSpawn = AppSpawnAction['spawn'];

function spawnOf(spawn: unknown): DispatchSpawn {
  if (!named(spawn)) return {};
  const shape = 'spawn is { title?, harness?, model?, transport?, cwd?, chat, device? }';
  if (typeof spawn !== 'object' || Array.isArray(spawn)) return invalid(shape);
  const out: DispatchSpawn = {};
  for (const [key, value] of Object.entries(spawn as Record<string, unknown>)) {
    if (named(value)) spawnFieldInto(out, key, value, shape);
  }
  return out;
}

function spawnFieldInto(out: DispatchSpawn, key: string, value: unknown, shape: string): void {
  if (key === 'device') {
    try { decodeTypedId('device', value, 'spawn.device'); } catch (error) { invalid(error instanceof Error ? error.message : String(error)); }
    out.device = value as string;
  } else if (key === 'transport') {
    if (value !== 'acp' && value !== 'pty') invalid('spawn.transport is "acp" (a chat UI session) or "pty" (a terminal session)');
    out.transport = value;
  } else if (key === 'chat') {
    if (value !== NOT_IN_ANY_CHAT && (typeof value !== 'string' || !UUID.test(value))) {
      invalid(`spawn.chat is a chat's id, a string as getContext() gives it, or "${NOT_IN_ANY_CHAT}"`);
    }
    out.chat = value as string;
  } else if (key === 'project') {
    invalid("spawn.project is gone (API 73): spawn.cwd, one of the group's folders on that computer");
  } else if (key === 'title' || key === 'harness' || key === 'model' || key === 'cwd') {
    if (typeof value !== 'string' || !value.trim()) invalid(`spawn.${key} is a non-empty string`);
    out[key] = value;
  } else invalid(`${shape}: no ${key}`);
}

/** Default choices filtered by the requested delivery and the host's available routes. */
export function dispatchOffers(call: Pick<DispatchCall, 'draft' | 'offers' | 'images'>, host: { inChat: boolean; agents: boolean }): DispatchOffer[] {
  const wanted = call.offers ?? (call.draft ? ['chat', 'my-agent'] : ['agent-in-chat', 'person-in-chat', 'my-agent', 'new-agent']);
  return wanted.filter((kind) => {
    switch (kind) {
      case 'chat':
        return call.draft;
      case 'my-agent':
        // A session's composer takes words only: images go into a chat's.
        return host.agents && !(call.draft && named(call.images));
      case 'agent-in-chat':
      case 'person-in-chat':
        return !call.draft && host.inChat;
      case 'new-agent':
        return !call.draft && host.agents;
    }
  });
}

/** What the host's sheet is asked: what will go, and which rows to show. */
export interface DispatchAsk {
  draft: boolean;
  offers: DispatchOffer[];
  /** The text, and each pill as it will read (`file · label`). */
  text: string;
  pills: string[];
  /** The chat the page is drawn for, and who is in it: the rows of `agent-in-chat` / `person-in-chat`. */
  chat: { id: string; name: string; members: { id: string; name: string; kind: 'human' | 'agent'; avatar?: string }[] } | null;
  /** The agent ticked to begin with and listed first among the person's: the one the call names, else the page's own session's. */
  preselect: string | null;
  /** For a draft: the person's agents with a session on this computer — the only composers a draft can go into. */
  local?: string[];
  visible: boolean;
  /** Phone only: the default computer for a new agent; the person can change it in the existing machine picker. */
  spawnOn?: string | null;
  /**
   * A pick of one without sending a message: `gugu.pickAgent` (the person's own agents) in the App's words; in the sheet's
   * own, `'gugu'` one of those agents and `'member'` one of `chat`'s people and agents.
   */
  pick?: AgentPickWords | 'gugu' | 'member';
}

/** The chosen target and the final text from the host sheet. */
export type DispatchPicked =
  | { to: { chat: string } | { chat: string; member: string } | { agent: string } | { new: true; device?: string }; visible: boolean; text: string }
  | null;

/** All of `gugu.pickAgent`'s sheet is the App's words: the host knows only that a person picks one of their agents. */
export interface AgentPickWords { title: string; subject: string; body: string; action: string; search: string; empty: string }

/** `gugu.pickAgent({ title, subject, body, action, search, empty, preselect?, write? })`, as the sheet is asked. */
export function pickAgentAsk(args: Record<string, unknown>): DispatchAsk {
  const word = (key: keyof AgentPickWords) => {
    const value = args[key];
    if (typeof value !== 'string' || !value.trim() || value.length > 1000) invalid(`pickAgent: ${key} is text of 1 to 1000 characters`);
    return value;
  };
  const pick = { title: word('title'), subject: word('subject'), body: word('body'), action: word('action'), search: word('search'), empty: word('empty') };
  return { pick, draft: false, offers: ['my-agent'], text: '', pills: [], chat: null, preselect: preselectOf(args.preselect), visible: false };
}

/** `<gugu-agent-picker>`'s press: the same sheet in gugu's own words, its current value ticked. */
export function chooseAgentAsk(args: Record<string, unknown>): DispatchAsk {
  return { pick: 'gugu', draft: false, offers: ['my-agent'], text: '', pills: [], chat: null, preselect: preselectOf(args.preselect), visible: false };
}

/** `<gugu-member-picker>`: one of that chat's people and agents, in the sheet's own words. */
export function chooseMemberAsk(chat: NonNullable<DispatchAsk['chat']>, args: Record<string, unknown>): DispatchAsk {
  return { pick: 'member', draft: false, offers: ['agent-in-chat', 'person-in-chat'], text: '', pills: [], chat, preselect: preselectOf(args.preselect), visible: false };
}

/** The member `<gugu-member-picker>`'s sheet answered with; null: cancelled. */
export function pickedMember<T extends { id: string }>(members: readonly T[], picked: DispatchPicked): T | null {
  if (!picked || !('member' in picked.to)) return null;
  const id = personId(picked.to.member);
  return members.find((member) => personId(member.id) === id) ?? null;
}

/** A completed pick can also authorize the requested write with the picked agent's bare id. */
export async function answerAgentPick(
  args: Record<string, unknown>,
  picked: DispatchPicked,
  write: (name: unknown, given: Record<string, unknown>) => Promise<unknown>,
): Promise<{ agent: string; written?: unknown } | { cancelled: true }> {
  if (!picked || !('agent' in picked.to)) return { cancelled: true };
  const agent = picked.to.agent;
  const asked = args.write as { name?: unknown; args?: Record<string, unknown>; agent?: unknown } | undefined;
  if (!asked) return { agent };
  if (typeof asked.agent !== 'string' || !asked.agent) invalid('pickAgent: write.agent names the argument for the agent');
  return { agent, written: await write(asked.name, { ...asked.args, [asked.agent]: agent.replace(/^user:/, '') }) };
}
