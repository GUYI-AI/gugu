// A message's avatar, Ctrl/Cmd-clicked, opens that sender's 1:1 beside (a person's DM, my agent's task), as a row's
// Ctrl/Cmd-click does. Someone else's agent has no 1:1 of mine: its card opens, as on a plain click.
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { MemberProfileAvatarButton } from '@/components/MemberProfileAvatarButton';
import type { MemberProfileCardModel } from '@/components/MemberProfileCard';
import type { ActiveMemberProfile } from '@/components/memberProfileModels';
import { MessageSenderContext } from '@/components/chat/MessageSenderContext';
import { Popover } from '@/components/ui/Popover';
import { OPEN_LINK_TARGET, type LinkNavigation } from '@/lib/guguLinks';
import { AuthContext } from '@/store/auth';
import '@/styles/tokens.css';
import '@renderer/index.css';

let harness: ReturnType<typeof createReactHarness>;
const opened: LinkNavigation['target'][] = [];
const record = (event: Event) => { event.preventDefault(); opened.push((event as CustomEvent<LinkNavigation>).detail.target); };
afterEach(() => { harness?.cleanup(); window.removeEventListener(OPEN_LINK_TARGET, record); opened.length = 0; });

const me = { id: 'me' } as never;
function Avatar({ member }: { member: MemberProfileCardModel }) {
  const [handle] = useState(() => Popover.createHandle<ActiveMemberProfile>());
  return (
    <AuthContext.Provider value={{ user: me } as never}>
      <MessageSenderContext.Provider value={{ kind: 'sender', userId: member.id, sourceChatId: 'group-1' }}>
        <MemberProfileAvatarButton member={member} testId={'message-avatar-profile-button' as never} messageSenderId={member.id}
          profile={{ handle, payload: { member } as ActiveMemberProfile }} />
      </MessageSenderContext.Provider>
    </AuthContext.Provider>
  );
}
const member = (id: string, type: 'human' | 'agent', ownerUserId?: string): MemberProfileCardModel =>
  ({ id, displayName: id, avatar: null, email: null, type, ownerUserId, role: 'member' }) as MemberProfileCardModel;
const click = async (meta: boolean) => {
  const button = document.querySelector<HTMLElement>('[data-profile-member-id]')!;
  await userEvent.click(button, meta ? { modifiers: ['ControlOrMeta'] } : undefined);
};

it.each([['a person', member('alice', 'human')], ['my agent', member('helper', 'agent', 'me')]])('Ctrl/Cmd on %s\'s avatar opens their 1:1 beside', async (_, who) => {
  window.addEventListener(OPEN_LINK_TARGET, record);
  harness = createReactHarness();
  await harness.render(<Avatar member={who} />);
  await click(true);
  expect(opened).toEqual([{ kind: 'sender', userId: who.id, sourceChatId: 'group-1', beside: true }]);
  await click(false);
  expect(opened, 'a plain click opens no 1:1, only the card').toHaveLength(1);
});

it('Ctrl/Cmd on someone else\'s agent opens nothing beside (its card, as a plain click)', async () => {
  window.addEventListener(OPEN_LINK_TARGET, record);
  harness = createReactHarness();
  await harness.render(<Avatar member={member('their-bot', 'agent', 'bob')} />);
  await click(true);
  expect(opened).toEqual([]);
});
