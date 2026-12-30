import { beforeAll, expect, it, vi } from 'vitest';
import { until } from '../../../../../../../tests/support/awaitCondition';

/** `<gugu-agent-picker>` and `<gugu-member-picker>` in a real Chromium, ui.js against a fake `window.gugu`. */
const agent = { agentId: 'user:a', name: 'Writer', computer: 'Studio', thisComputer: false, online: false, face: null };
const members = [{ id: 'user:lin', name: 'Lin', kind: 'human' as const }, { id: 'user:a', name: 'Writer', kind: 'agent' as const }];
const chooseAgent = vi.fn(async () => agent);
const chooseMember = vi.fn(async () => members[1]);

const element = (id: string) => document.getElementById(id) as HTMLElement & { value?: string; agent?: unknown; member?: unknown };
const button = (id: string) => element(id).shadowRoot!.querySelector('button')!;
const text = (id: string) => [...button(id).querySelectorAll('[part="name"], [part="where"]')].map((part) => part.textContent);

let roster = members;
/** What ui.js looks at again now and then. */
const every = vi.spyOn(window, 'setInterval');

beforeAll(async () => {
  Object.assign(window, { gugu: {
    getContext: async () => ({ locale: 'en-US', themeMode: 'light', chat: { id: 'group', name: 'group', kind: 'group' } }),
    onContextChanged: () => () => {},
    chooseAgent, chooseMember, agentCard: async () => agent, chats: { members: async () => ({ members: roster }) },
  } });
  await import('@/session/app-runtime/ui/ui-entry');
  document.body.innerHTML = '<gugu-agent-picker id="agent"></gugu-agent-picker><gugu-member-picker id="member"></gugu-member-picker>';
  await until('both buttons are drawn', () => !!element('agent').shadowRoot?.querySelector('button') && !!element('member').shadowRoot?.querySelector('button'));
});

it('shows what the sheet picked and says so once', async () => {
  for (const [id, said] of [['agent', ['Writer', 'Studio · Offline']], ['member', ['Writer', 'Agent']]] as const) {
    const changed = vi.fn();
    element(id).addEventListener('change', changed);
    button(id).click();
    await until(`${id} shows the pick`, () => text(id).join() === said.join());
    expect(element(id).value).toBe('user:a');
    button(id).click();
    await until(`${id} has answered again`, () => button(id).ariaExpanded === 'false');
    expect(changed).toHaveBeenCalledOnce();
  }
  expect(element('agent').agent).toEqual({ agentId: 'user:a', name: 'Writer', computer: 'Studio', thisComputer: false, online: false });
  expect(element('member').member).toEqual(members[1]);
});

it('reads the value it is given, and drops a pick from a chat it no longer shows', async () => {
  element('member').value = 'user:lin';
  await until('the member is read', () => text('member').join() === 'Lin');
  let answer!: (member: (typeof members)[number]) => void;
  chooseMember.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  button('member').click();
  await until('the sheet is asked', () => !!answer);
  element('member').setAttribute('chat', 'other');
  await until('the other chat is shown', () => chooseMember.mock.calls.length > 0 && text('member').join() === 'Lin');
  answer(members[1]!);
  await until('the press is over', () => button('member').ariaExpanded === 'false');
  expect(element('member').value).toBe('user:lin');
});

it('shows a member who left the chat as gone at its next look', async () => {
  element('member').removeAttribute('chat');
  element('member').value = 'user:a';
  await until('the member is read', () => text('member').join() === 'Writer,Agent');
  roster = members.filter((member) => member.id !== 'user:a');
  const look = every.mock.calls.find((call) => call[1] === 30_000)![0] as () => void;
  look();
  await until('the member is gone', () => element('member').member === null && text('member').join() !== 'Writer,Agent');
});
