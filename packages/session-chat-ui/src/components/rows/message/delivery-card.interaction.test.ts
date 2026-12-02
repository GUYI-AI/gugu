// @vitest-environment jsdom
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatCommands } from '@session-chat/commands';
import { CachesContext } from '@session-chat/components/contexts/CachesContext';
import { CommandsContext } from '@session-chat/components/contexts/CommandsContext';
import { createChatCaches } from '@session-chat/core/caches';
import { DEFAULT_THEME } from '@session-chat/core/theme';
import { SenderAvatarProvider } from '@session-chat/lib/sender-avatar';
import type { ChatMessage } from '@session-chat/model';
import { DELIVERY_VARS, DeliveryCard, deliveryFactsId } from './DeliveryCard';
import { messageUnitDef, normalizeMessage } from './message.def';

const ENVELOPE = `<gugu_delivery route="system" from="Alice" from_id="user:alice" msg="msg:notice" at="2026-09-03 12:00">
  <reply_to msg="msg:quoted" from_id="user:bob" from="Bob"><![CDATA[The earlier plan]]></reply_to>
  <![CDATA[Received words.]]>
</gugu_delivery>`;

const mounted: Array<() => void> = [];

function mount(item: ChatMessage, getCommands: () => ChatCommands = () => ({})) {
  const [avatar, setAvatar] = createSignal<string | null>(null);
  const [open, setOpen] = createSignal(false);
  const isCollapsed = (id: string) => id === deliveryFactsId(item.id) && open();
  const caches = createChatCaches();
  const host = document.createElement('div');
  document.body.appendChild(host);
  const messageVars = messageUnitDef.vars;
  if (!messageVars) throw new Error('message variables unavailable');

  const dispose = render(
    () => CommandsContext.Provider({
      value: getCommands,
      get children() {
        return SenderAvatarProvider({
          value: (fromId) => fromId === 'user:alice' ? avatar() : null,
          get children() {
            return CachesContext.Provider({
              value: caches,
              get children() {
                return DeliveryCard({
                  data: item,
                  vars: DELIVERY_VARS,
                  messageVars,
                  ctx: {
                    viewState: { isCollapsed },
                    measureCtx: () => ({
                      width: 640,
                      theme: DEFAULT_THEME,
                      caches,
                      isCollapsed,
                      expanded: isCollapsed,
                    }),
                  },
                });
              },
            });
          },
        });
      },
    }),
    host,
  );
  mounted.push(() => {
    dispose();
    host.remove();
    caches.clearAll();
  });
  return { host, setAvatar, setOpen };
}

const notice = (text = ENVELOPE) => normalizeMessage({ kind: 'message', id: 'delivery', role: 'user', text });

describe('delivery card interactions', () => {
  beforeEach(() => vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return { font: '', measureText: (text: string) => ({ width: text.length * 7 }) };
    }
  }));
  afterEach(() => {
    for (const dispose of mounted.splice(0)) dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses the projected quote target when the host wires navigation', () => {
    const onConversationReply = vi.fn();
    const [commands, setCommands] = createSignal<ChatCommands>({});
    const { host } = mount({
      ...notice(),
      conversationReply: { itemId: 'projected-quote', text: 'The earlier plan' },
    }, commands);
    const quote = host.querySelector<HTMLButtonElement>('[data-slot="delivery-reply"]');

    expect(quote?.disabled).toBe(true);
    expect(quote?.title).toBe('The earlier plan');
    quote?.click();
    expect(onConversationReply).not.toHaveBeenCalled();

    setCommands({ onConversationReply });
    expect(quote?.disabled).toBe(false);
    quote?.click();
    expect(onConversationReply).toHaveBeenCalledExactlyOnceWith('projected-quote');
  });

  it('keeps the avatar slot and recovers when a new URL follows a failed image', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { host, setAvatar } = mount(notice());
    const slot = host.querySelector<HTMLElement>('[data-slot="delivery-avatar"]');
    expect(slot?.dataset.avatarState).toBe('empty');

    setAvatar('/old-face.png');
    expect(slot?.querySelector('img')?.getAttribute('src')).toBe('/old-face.png');
    slot?.querySelector('img')?.dispatchEvent(new Event('error'));
    expect(slot?.dataset.avatarState).toBe('empty');
    expect(slot?.querySelector('img')).toBeNull();

    setAvatar('/new-face.png');
    expect(host.querySelector('[data-slot="delivery-avatar"]')).toBe(slot);
    expect(slot?.querySelector('img')?.getAttribute('src')).toBe('/new-face.png');
  });

  it('keeps facts tied to the current delivery and hides a stale expansion on chat inputs', () => {
    const system = mount(notice());
    const chat = mount(notice(ENVELOPE.replace('route="system"', 'route="chat"')));

    expect(system.host.querySelector('[data-collapse-id]')?.getAttribute('aria-expanded')).toBe('false');
    system.setOpen(true);
    chat.setOpen(true);

    expect(system.host.querySelector('[data-collapse-id]')?.getAttribute('aria-expanded')).toBe('true');
    expect(system.host.querySelector('[data-fact="sender"]')?.textContent).toBe('Alice (user:alice)');
    expect(chat.host.querySelector('[data-slot="delivery-facts"]')).toBeNull();
    expect(chat.host.querySelector('[data-gugu-body]')?.textContent).toContain('Received words.');
  });
});
