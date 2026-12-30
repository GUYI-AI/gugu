import { preselectOf, type AgentPickWords, type DispatchAsk, type DispatchPicked } from './app-dispatch-core';
import { chatOf } from './app-messages-core';
import { personId } from './app-runtime-protocol';
import type { ExtensionAgentCard } from './bridge-protocol';

/**
 * The picks of one, with nothing sent: `gugu.pickAgent` in the App's words, `<gugu-agent-picker>` and
 * `<gugu-member-picker>` in gugu's own. One sheet (DispatchSheet) and one run of it for every host: a host says only how
 * it opens the sheet and reads whom was picked.
 */
export type PickVerb = 'pickAgent' | 'chooseAgent' | 'chooseMember';

type ChatMember = NonNullable<DispatchAsk['chat']>['members'][number];

export interface PickHost<Member extends ChatMember> {
  open(ask: DispatchAsk): Promise<DispatchPicked>;
  agentCard(agentId: string): Promise<ExtensionAgentCard | null>;
  members(chat: string): Promise<Member[]>;
  chat(chat: string): Promise<{ name?: string | null } | null | undefined>;
  write(name: unknown, given: Record<string, unknown>): Promise<unknown>;
}

function invalid(message: string): never {
  throw Object.assign(new Error(message), { code: 'invalid' as const });
}

/** All of `gugu.pickAgent`'s sheet is the App's words. */
function appWords(args: Record<string, unknown>): AgentPickWords {
  const word = (key: keyof AgentPickWords) => {
    const value = args[key];
    if (typeof value !== 'string' || !value.trim() || value.length > 1000) invalid(`pickAgent: ${key} is text of 1 to 1000 characters`);
    return value;
  };
  return { title: word('title'), subject: word('subject'), body: word('body'), action: word('action'), search: word('search'), empty: word('empty') };
}

/** The sheet as a pick asks it: nothing to write and nothing sent. */
function askFor(pick: NonNullable<DispatchAsk['pick']>, args: Record<string, unknown>, chat: DispatchAsk['chat'] = null): DispatchAsk {
  const offers: DispatchAsk['offers'] = chat ? ['agent-in-chat', 'person-in-chat'] : ['my-agent'];
  return { pick, draft: false, offers, text: '', pills: [], chat, preselect: preselectOf(args.preselect), visible: false };
}

export async function pickOne<Member extends ChatMember>(verb: PickVerb, args: Record<string, unknown>, host: PickHost<Member>): Promise<unknown> {
  if (verb === 'chooseMember') {
    const id = chatOf(args);
    const [members, read] = await Promise.all([host.members(id), host.chat(id)]);
    const picked = await host.open(askFor('member', args, { id, name: read?.name ?? '', members }));
    if (!picked || !('member' in picked.to)) return null;
    const member = personId(picked.to.member);
    return members.find((each) => personId(each.id) === member) ?? null;
  }
  const picked = await host.open(askFor(verb === 'pickAgent' ? appWords(args) : 'gugu', args));
  const agent = picked && 'agent' in picked.to ? picked.to.agent : null;
  if (verb === 'chooseAgent') return agent ? host.agentCard(agent) : null;
  if (!agent) return { cancelled: true };
  const write = args.write as { name?: unknown; args?: Record<string, unknown>; agent?: unknown } | undefined;
  if (!write) return { agent };
  // The press that picked also authorizes the write, with the picked agent's bare id.
  if (typeof write.agent !== 'string' || !write.agent) invalid('pickAgent: write.agent names the argument for the agent');
  return { agent, written: await host.write(write.name, { ...write.args, [write.agent]: agent.replace(/^user:/, '') }) };
}
