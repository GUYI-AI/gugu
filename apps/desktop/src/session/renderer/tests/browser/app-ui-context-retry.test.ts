import { expect, it, vi } from 'vitest';
import { until } from '../../../../../../../tests/support/awaitCondition';

it('a later avatar draw gets a fresh chat after a failed context read, shared by all new faces', async () => {
  const first = Promise.withResolvers<never>();
  const getContext = vi.fn(async () => ({ chat: { id: 'chat-1' } })).mockReturnValueOnce(first.promise);
  const members = vi.fn(async () => ({ members: [{ id: 'user:lin', name: 'Robin', kind: 'human' }] }));
  const version = document.createElement('script');
  version.dataset.guguApiVersion = '27';
  document.head.append(version);
  vi.stubGlobal('gugu', { getContext, chats: { members } });
  const draw = () => {
    const face = document.createElement('gugu-avatar');
    face.setAttribute('user', 'user:lin');
    face.setAttribute('name', '');
    face.setAttribute('label', 'Guest');
    return document.body.appendChild(face);
  };
  const name = (face: HTMLElement) => face.shadowRoot?.querySelector('.name')?.textContent;
  try {
    await import('@/session/app-runtime/ui/ui-entry');
    const original = draw();
    first.reject(new Error('Chat unavailable'));
    await until('first avatar rendered', () => Boolean(name(original)));
    expect(name(original)).toBe('Guest');
    expect(getContext).toHaveBeenCalledOnce();
    expect(members).not.toHaveBeenCalled();

    const next = draw(), other = draw();
    await until('both new avatars rendered', () => Boolean(name(next) && name(other)));
    expect([name(next), name(other)]).toEqual(['Robin', 'Robin']);
    expect(getContext).toHaveBeenCalledTimes(2);
    expect(members).toHaveBeenCalledExactlyOnceWith({ chat: 'chat-1' });
  } finally {
    document.body.replaceChildren();
    version.remove();
    vi.unstubAllGlobals();
  }
});
