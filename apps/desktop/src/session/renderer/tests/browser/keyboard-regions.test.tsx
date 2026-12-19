import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { page, userEvent } from '@vitest/browser/context';
import { commands } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppKeyboardShortcuts } from '@renderer/lib/components/app-keyboard-shortcuts';
import { dispatchKey, KeyboardDispatcher } from '@renderer/lib/commands/keyboard-dispatcher';
import { SessionKeyboardNavListener } from '@renderer/features/sidebar/session-keyboard-nav-listener';
import { isMacHost } from '@shared/host-os';
import { bridgeHotkeys } from '@renderer/lib/aux-document';
import { createChatView, createChatContext, createChatState, type TranscriptTurn } from '@gugu/session-chat-ui';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';

declare module 'vitest/browser' {
  interface BrowserCommands {
    /** A real mouse press at (x, y), and its release at (x, y), each with a key pressed right after the press or just before the release (vitest.config.ts; this file runs with scrollbars drawn, @@@scrollbars-shown). */
    pressMouse: (x: number, y: number, key?: string) => Promise<void>;
    releaseMouse: (x: number, y: number, key?: string) => Promise<void>;
  }
}
const saved = vi.hoisted(() => ({ keyboard: { vimNavigation: true } as import('@shared/effective-hotkey').ShortcutOverrides }));
const mod = isMacHost() ? 'Meta' : 'Control';
const prev = `{${mod}>}[[{/${mod}}`, next = `{${mod}>}]{/${mod}}`;
vi.mock('@renderer/features/settings/use-app-settings-key', async () => {
  const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble');
  return { useAppSettingsKey: () => fakeAppSettings(saved.keyboard) };
});
vi.mock('@renderer/lib/layout/layout-provider', () => ({ useWorkspaceLayoutContext: () => ({ exitZenMode: () => {} }) }));
vi.mock('@renderer/lib/layout/navigation-provider', () => ({
  useWorkspaceSlots: () => ({ currentView: 'home' }), useParams: () => ({ params: {} }),
}));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('@renderer/lib/modal/modal-provider', () => ({ useShowModal: () => vi.fn(), showModal: vi.fn() }));

/** The marks the real sidebar, panes, messages and review list carry, left to right. */
const SCREEN = `
  <div style="display:flex;width:900px;height:500px">
    <div data-region="inner-sidebar" style="width:200px">
      <section data-inner-sidebar-section="topics" style="position:relative">
        ${[0, 1, 2, 3].map((n) => `<div role="listitem"><button data-topic-row="t${n}" ${n === 1 ? 'aria-current="page"' : ''}>Topic ${n}</button></div>`).join('')}
      </section>
      <section data-inner-sidebar-section="agents" style="position:relative">
        ${[...Array(12).keys()].map((n) => `<div role="treeitem" tabindex="0" data-session-id="a${n}" style="height:20px">Agent ${n}</div>`).join('')}
      </section>
    </div>
    <div data-screen-block="b" style="width:400px;position:relative">
      <div data-pane-content tabindex="-1" style="position:relative;height:100%">
        ${[...Array(9).keys()].map((n) => `<div data-msg-id="m${n}"><div data-message-bubble>Message ${n}</div></div>`).join('')}
        <div data-testid="prompt-editor" contenteditable="true" style="min-height:20px"></div>
      </div>
    </div>
    <div id="right" data-pane-content tabindex="-1" style="width:300px;position:relative">
      <button data-region-row>File 0</button><br><button data-region-row>File 1</button>
    </div>
  </div>`;

let root: Root;
let app: HTMLElement;
let screen: HTMLElement;
const $ = (selector: string) => screen.querySelector<HTMLElement>(selector)!;
const composer = () => $('[data-testid="prompt-editor"]');
const at = () => {
  const active = document.activeElement as HTMLElement;
  return active.dataset.topicRow ?? active.dataset.sessionId ?? active.dataset.msgId ?? active.dataset.testid ?? active.id ?? active.textContent;
};
const J = '{Shift>}J{/Shift}', K = '{Shift>}K{/Shift}';
const press = async (...keys: string[]) => { for (const key of keys) await userEvent.keyboard(key); };
/**
 * A real press on the middle of `list`'s scrollbar thumb, where its scroll puts it; `release` drags it `dy` and lets go.
 * `key` comes right after the press, or with `release`, just before letting go.
 */
const onBar = async (list: HTMLElement, key?: string) => {
  const box = list.getBoundingClientRect(), bar = box.width - list.clientWidth;
  expect(bar).toBeGreaterThan(0);
  const { clientHeight: seen, scrollHeight: whole, scrollTop: top } = list;
  const thumb = seen * seen / whole, thumbTop = (top / (whole - seen)) * (seen - thumb);
  const x = box.right - bar / 2, y = box.top + list.clientTop + thumbTop + thumb / 2;
  await commands.pressMouse(x, y, key);
  return { release: (dy: number, key?: string) => commands.releaseMouse(x, y + dy, key) };
};
/**
 * A press on the agents list's scrollbar, beside its rows: it only scrolls that list. The press alone, dispatched in an
 * 8px strip the list reports as its bar's; a real one on a drawn bar is `onBar`.
 */
const onAgentScrollbar = (button: 'left' | 'right' = 'left', within: ParentNode = screen) => {
  const list = within.querySelector<HTMLElement>('[data-inner-sidebar-section="agents"]')!;
  list.style.cssText += ';height:100px;overflow-y:scroll';
  const box = list.getBoundingClientRect();
  Object.defineProperty(list, 'clientWidth', { configurable: true, get: () => box.width - 8 });
  expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
  list.dispatchEvent(new (list.ownerDocument.defaultView as typeof window).PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, composed: true, isPrimary: true, pointerType: 'mouse',
    button: button === 'left' ? 0 : 2, buttons: button === 'left' ? 1 : 2, clientX: box.right - 4, clientY: box.top + 50,
  }));
};

beforeEach(async () => {
  await page.viewport(1280, 800);
  app = document.body.appendChild(document.createElement('div'));
  screen = document.body.appendChild(document.createElement('div'));
  screen.innerHTML = SCREEN;
  root = createRoot(app);
  await act(async () => root.render(<><KeyboardDispatcher /><AppKeyboardShortcuts /><SessionKeyboardNavListener /></>));
});
afterEach(async () => {
  saved.keyboard = { vimNavigation: true };
  await act(async () => root.unmount());
  app.remove();
  screen.remove();
});

describe('from region to region', () => {
  it('leaves the composer alone by default and drops the ring when switched off', async () => {
    composer().focus();
    await press('{Escape}');
    expect(at()).toBe('m8');
    saved.keyboard = {};
    await act(async () => root.render(<><KeyboardDispatcher /><AppKeyboardShortcuts /><SessionKeyboardNavListener /></>));
    expect(screen.querySelector('[data-keyboard-row]')).toBeNull();
    composer().focus();
    await press('{Escape}', '{F6}', next, 'jk');
    expect(at()).toBe('prompt-editor');
    expect(composer().textContent).toContain('jk');
    expect(screen.querySelector('.gg-region-edge')).toBeNull();
  });

  it('visits the outer conversation list, starts on its selected chat and skips a hidden list', async () => {
    const left = document.createElement('aside');
    left.dataset.region = 'left-sidebar';
    left.style.cssText = 'width:120px;height:300px;position:relative';
    left.innerHTML = '<div data-region="sidebar-chat-list"><div role="listbox"><button data-chat-row="a">Alpha</button><button data-chat-row="b" aria-selected="true">Beta</button></div></div>';
    screen.firstElementChild!.prepend(left);
    const opened = vi.fn();
    left.querySelector('button')!.addEventListener('click', opened);
    await press(next);
    expect(document.activeElement?.textContent).toBe('Beta');
    await press('k');
    expect(document.activeElement?.textContent).toBe('Alpha');
    expect(opened).not.toHaveBeenCalled();
    await press('{Enter}');
    expect(opened).toHaveBeenCalledOnce();
    await press(next);
    expect(at()).toBe('a0');
    await press(prev);
    expect(document.activeElement?.textContent).toBe('Beta');
    left.hidden = true;
    composer().focus();
    await press(next, next);
    expect(at()).toBe('a0');
  });

  it('Mod+] goes right, Mod+[ left, F6 the same, around the ends; each lands on what it shows', async () => {
    const seen: string[] = [];
    for (const key of [next, '{F6}', '{F6}', '{F6}', next]) { await press(key); seen.push(at() || document.activeElement!.textContent!); }
    expect(seen).toEqual(['a0', 't1', 'm8', 'File 0', 'a0']);
    await press(prev);
    expect(document.activeElement!.textContent).toBe('File 0');
    await press('{Shift>}{F6}{/Shift}');
    expect(at()).toBe('m8');
  });

  it.each([
    ['brackets', prev, next],
    ['function keys', '{Shift>}{F6}{/Shift}', '{F6}'],
  ])('moves left from the chat to topics, then agents, and back with %s', async (_, left, right) => {
    composer().focus();
    const seen = [];
    for (const key of [left, left, right, right]) {
      await press(key);
      seen.push(at());
    }
    expect(seen).toEqual(['t1', 'a0', 't1', 'm8']);
  });

  it('skips a collapsed agent list between topics and the outer column', async () => {
    $('[data-inner-sidebar-section="agents"]').hidden = true;
    composer().focus();
    await press(prev);
    expect(at()).toBe('t1');
    await press(prev);
    expect(document.activeElement!.textContent).toBe('File 0');
  });

  it("walks up from the topics to the group's own row; Enter there opens the main chat on its newest message", async () => {
    const group = document.createElement('div');
    group.dataset.innerHead = 'g';
    const head = group.appendChild(document.createElement('button'));
    head.dataset.innerHeadOpen = '';
    head.textContent = 'Group';
    // The real head row opens the main chat: a little later the pane holds the group's slot with its chat drawn in it,
    // and the row is the current page.
    head.addEventListener('click', () => {
      $('[data-topic-row="t1"]').removeAttribute('aria-current');
      head.setAttribute('aria-current', 'page');
      setTimeout(() => {
        const pane = $('[data-screen-block="b"] [data-pane-content]');
        const slot = document.createElement('div');
        slot.dataset.chatSlot = 'g';
        slot.append(...pane.childNodes);
        pane.append(slot);
      }, 50);
    });
    $('[data-region="inner-sidebar"]').prepend(group);
    composer().focus();
    await press(prev, 'k', 'k');
    expect(document.activeElement).toBe(head);
    expect(head.hasAttribute('data-keyboard-row')).toBe(true);
    expect($('[data-inner-sidebar-section="topics"] .gg-region-edge')).not.toBeNull();
    await press('k');
    expect(document.activeElement).toBe(head);
    await press('j');
    expect(at()).toBe('t0');
    await press('k', '{Enter}');
    await until('the main chat takes the keyboard on its newest message', at, (row) => row === 'm8');
    expect(head.hasAttribute('data-keyboard-row')).toBe(false);
    // From the main chat, the topics start on its row.
    await press(prev);
    expect(document.activeElement).toBe(head);
  });

  it("skips a topics section with no topic even though the group's row is there", async () => {
    const head = document.createElement('button');
    head.dataset.innerHeadOpen = '';
    $('[data-region="inner-sidebar"]').prepend(head);
    $('[data-inner-sidebar-section="topics"]').replaceChildren();
    composer().focus();
    await press(prev);
    expect(at()).toBe('a0');
  });

  describe("Enter on the group's row, as its chat arrives", () => {
    /**
     * The group's row above the column. Its click opens the main chat: a little later the pane holds the group's slot,
     * its message box inside as in the app (unless `box` is false: a slot registered before its chat is drawn into it),
     * and `fill` draws the rest.
     */
    const groupRow = (fill: (slot: HTMLElement) => void, { box = true } = {}) => {
      const group = document.createElement('div');
      group.dataset.innerHead = 'g';
      const head = group.appendChild(document.createElement('button'));
      head.dataset.innerHeadOpen = '';
      head.textContent = 'Group';
      head.addEventListener('click', () => {
        $('[data-topic-row="t1"]').removeAttribute('aria-current');
        head.setAttribute('aria-current', 'page');
        setTimeout(() => {
          const slot = document.createElement('div');
          slot.dataset.chatSlot = 'g';
          if (box) slot.append(composer());
          $('[data-screen-block="b"] [data-pane-content]').replaceChildren(slot);
          fill(slot);
        }, 50);
      });
      $('[data-region="inner-sidebar"]').prepend(group);
      return head;
    };
    const message = (id: string, style = '') => {
      const row = document.createElement('div');
      row.dataset.msgId = id;
      row.style.cssText = style;
      row.innerHTML = `<div data-message-bubble>${id}</div>`;
      return row;
    };
    const toGroup = () => press(prev, 'k', 'k', '{Enter}');

    it('waits while the group is still reading, then takes its newest message, not the box', async () => {
      let release = () => {};
      const head = groupRow((slot) => {
        const reading = slot.appendChild(document.createElement('div'));
        reading.dataset.testid = 'chat-message-list';
        reading.setAttribute('role', 'status');
        release = () => { reading.remove(); slot.append(message('g1'), message('g2')); };
      });
      composer().focus();
      await toGroup();
      await until('the group is open and still reading', () => !!screen.querySelector('[data-chat-slot="g"] [role="status"]'));
      await new Promise((done) => setTimeout(done, 200));
      expect(document.activeElement).toBe(head);
      release();
      await until('its newest message takes the keyboard', at, (row) => row === 'g2');
      await press('k');
      expect(at()).toBe('g1');
      expect(composer().textContent).toBe('');
    });

    it('a drag on another list\'s scrollbar while it reads leaves the way to its newest message open', async () => {
      let release = () => {};
      groupRow((slot) => {
        const reading = slot.appendChild(document.createElement('div'));
        reading.dataset.testid = 'chat-message-list';
        reading.setAttribute('role', 'status');
        release = () => { reading.remove(); slot.append(message('g1'), message('g2')); };
      });
      composer().focus();
      await toGroup();
      await until('the group is open and still reading', () => !!screen.querySelector('[data-chat-slot="g"] [role="status"]'));
      onAgentScrollbar();
      release();
      await until('its newest message takes the keyboard', at, (row) => row === 'g2');
      expect(composer().textContent).toBe('');
    });

    it('lands in the group\'s chat even when its topics scroll out of view while it reads', async () => {
      let release = () => {};
      groupRow((slot) => {
        const reading = slot.appendChild(document.createElement('div'));
        reading.dataset.testid = 'chat-message-list';
        reading.setAttribute('role', 'status');
        release = () => { reading.remove(); slot.append(message('g1'), message('g2')); };
      });
      // As the app's column: the group's row stays on top, topics and agents scroll beneath it.
      const scroll = $('[data-region="inner-sidebar"]').appendChild(document.createElement('div'));
      scroll.style.cssText = 'height:100px;overflow:auto';
      scroll.append($('[data-inner-sidebar-section="topics"]'), $('[data-inner-sidebar-section="agents"]'));
      composer().focus();
      await toGroup();
      await until('the group is open and still reading', () => !!screen.querySelector('[data-chat-slot="g"] [role="status"]'));
      scroll.scrollTop = 130;
      await new Promise((done) => setTimeout(done, 100));
      release();
      await until('its newest message takes the keyboard', at, (row) => row === 'g2');
      expect(composer().textContent).toBe('');
    });

    it('goes to the box of a group that has read it has no message', async () => {
      groupRow(() => {});
      composer().focus();
      await toGroup();
      await until('the box takes the keyboard', at, (row) => row === 'prompt-editor');
    });

    /** A slot of chat `id` holding its messages `ids`, its own box beneath. */
    const chat = (id: string, ids: string[]) => {
      const slot = document.createElement('div');
      slot.dataset.chatSlot = id;
      slot.append(...ids.map((row) => message(row)));
      return slot;
    };

    it('waits for a slot that is registered before its chat is drawn into it', async () => {
      groupRow((slot) => setTimeout(() => slot.append(message('g1'), message('g2'), composer()), 150), { box: false });
      composer().focus();
      await toGroup();
      await until('its newest message takes the keyboard', at, (row) => row === 'g2');
      await press('k');
      expect(at()).toBe('g1');
    });

    it.each([
      ['the pane is given to another chat', (g: HTMLElement, pane: HTMLElement, w: HTMLElement) => { g.remove(); pane.replaceChildren(w); }],
      ['the group moves to another pane and another chat takes this one', (g: HTMLElement, pane: HTMLElement, w: HTMLElement) => {
        $('#right').replaceChildren(g);
        pane.replaceChildren(w);
      }],
    ])('drops the wait for its latest when %s', async (_, move) => {
      let release = () => {};
      const head = groupRow((slot) => {
        const list = slot.insertBefore(document.createElement('div'), slot.firstChild);
        list.dataset.unreadStreamSurface = 'main';
        list.append(message('g1'), message('g2'));
        const notice = slot.insertBefore(document.createElement('div'), list.nextSibling);
        notice.dataset.testid = 'chat-tail-notice';
        notice.textContent = 'Back to latest';
        release = () => { notice.remove(); list.append(message('g3'), message('g4')); };
      });
      composer().focus();
      await toGroup();
      await until('the group waits for its latest', () => !!screen.querySelector('[data-chat-slot="g"] [data-testid="chat-tail-notice"]'));
      await new Promise((done) => setTimeout(done, 100));
      const pane = $('[data-screen-block="b"] [data-pane-content]');
      move($('[data-chat-slot="g"]'), pane, chat('w', ['w1', 'w2', 'w3', 'w4']));
      await new Promise((done) => setTimeout(done, 200));
      release();
      await new Promise((done) => setTimeout(done, 200));
      expect(at()).not.toBe('w4');
      expect(at()).not.toBe('g4');
      expect(document.activeElement).toBe(head);
    });

    it('retires when the group opens in another window instead', async () => {
      const head = groupRow(() => {});
      composer().focus();
      const away = vi.spyOn(document, 'hasFocus');
      // The open raises the window that already shows the group: from then on this one is no longer in front.
      head.addEventListener('click', () => away.mockReturnValue(false));
      try {
        await toGroup();
        await new Promise((done) => setTimeout(done, 200));
        expect(document.activeElement).toBe(head);
        expect(at()).not.toBe('prompt-editor');
      } finally {
        away.mockRestore();
      }
    });

    it('brings a scrolled-up group list back to its latest before taking its newest message', async () => {
      groupRow((slot) => {
        // A list that mounts only the rows in view, opened far above its end.
        const scroller = slot.appendChild(document.createElement('div'));
        scroller.dataset.unreadStreamSurface = 'main';
        scroller.style.cssText = 'height:200px;overflow:auto';
        const content = scroller.appendChild(document.createElement('div'));
        content.style.cssText = 'position:relative;height:1200px';
        const draw = () => {
          const first = Math.floor(scroller.scrollTop / 30);
          content.replaceChildren(...Array.from({ length: 8 }, (_, n) => first + n).filter((n) => n < 40)
            .map((n) => message(`h${n}`, `position:absolute;top:${n * 30}px;height:30px`)));
        };
        scroller.addEventListener('scroll', draw);
        draw();
      });
      composer().focus();
      await toGroup();
      await until('the actual newest message takes the keyboard', at, (row) => row === 'h39');
    });
  });

  it('passes a folded section and a hidden column', async () => {
    $('[data-inner-sidebar-section="topics"]').replaceChildren();
    $('#right').style.display = 'none';
    await press('{F6}');
    expect(at()).toBe('a0');
    await press('{F6}', '{F6}');
    expect(at()).toBe('a0');
  });

  it('draws one line round the region it went to, kept while walking inside, gone with the pointer', async () => {
    await press('{F6}');
    const line = $('.gg-region-edge');
    expect(line.parentElement).toBe($('[data-inner-sidebar-section="agents"]'));
    await press('j');
    expect($('.gg-region-edge')).toBe(line);
    expect(screen.querySelectorAll('[data-keyboard-row]')).toHaveLength(1);
    await userEvent.click($('[data-msg-id="m0"]'));
    expect(screen.querySelector('.gg-region-edge, [data-keyboard-row]')).toBeNull();
  });

  it('goes into a page that takes typing: the editor, not its frame', async () => {
    $('#right').innerHTML = '<div class="cm-editor"><div class="cm-content" contenteditable="true">code</div></div>';
    await press('{Shift>}{F6}{/Shift}');
    expect(document.activeElement!.className).toBe('cm-content');
    await press('jk8');
    expect($('.cm-content').textContent).toContain('jk8');
  });

  it.each(['--chat-dock-h', '--chat-composer-slot-h'])('brings a message above the box that floats over the list (%s)', async (height) => {
    const pane = $('[data-screen-block="b"] [data-pane-content]');
    pane.innerHTML = `<div class="gg-scroll-top-fade" style="height:300px;overflow-y:auto;${height}:120px">
      ${[...Array(20).keys()].map((n) => `<div data-msg-id="m${n}" style="height:40px"><div data-message-bubble>Message ${n}</div></div>`).join('')}
      <div style="height:120px"></div></div>`;
    await press('{Shift>}{F6}{/Shift}', '{Shift>}{F6}{/Shift}');
    expect(at()).toBe('m19');
    const list = pane.firstElementChild!;
    expect($('[data-msg-id="m19"]').getBoundingClientRect().bottom).toBeLessThanOrEqual(list.getBoundingClientRect().bottom - 120);
  });

  it('scrolls a page that only reads', async () => {
    $('#right').innerHTML = '<div style="height:400px;overflow-y:auto"><div style="height:3000px">document</div></div>';
    await press('{Shift>}{F6}{/Shift}', 'j');
    const doc = $('#right').firstElementChild!;
    const line = doc.scrollTop;
    expect(line).toBeGreaterThan(0);
    await press(J);
    expect(doc.scrollTop).toBe(line * 6);
    await press(K, 'k');
    expect(doc.scrollTop).toBe(0);
  });
});

describe('rows', () => {
  it('j/k one row, J/K five, digits count, any other key drops the count', async () => {
    await press('{F6}');
    const seen: string[] = [];
    for (const key of ['j', J, 'k', '4k', '8j', K]) { await press(key); seen.push(at()); }
    expect(seen).toEqual(['a1', 'a6', 'a5', 'a1', 'a9', 'a4']);
    await press('3', 'x', 'j');
    expect(at()).toBe('a5');
    await press('99j');
    expect(at()).toBe('a11');
    expect(composer().textContent).toBe('');
  });

  it('one message is one row, drawn in several blocks or not', async () => {
    composer().insertAdjacentHTML('beforebegin', '<div data-agent-conversation>' + ['x', 'y', 'y', 'y', 'z'].map((id, n) => `<div data-row-kind="text" data-item-id="${id}" data-n="${n}">${id}</div>`).join('') + '</div>');
    await press('{F6}', '{F6}', '{F6}');
    const seen: string[] = [];
    for (const key of ['k', 'k']) { seen.push((document.activeElement as HTMLElement).dataset.n!); await press(key); }
    expect([...seen, (document.activeElement as HTMLElement).dataset.n]).toEqual(['4', '1', '0']);
  });

  it('Enter opens a row and hands the keyboard to the message box; on a message it opens the menu', async () => {
    const opened = vi.fn(), menu = vi.fn((event: Event) => event.preventDefault());
    $('[data-inner-sidebar-section="topics"]').addEventListener('click', opened);
    $('[data-msg-id="m8"]').addEventListener('contextmenu', menu);
    await press('{F6}', '{F6}', '{Enter}');
    expect(at()).toBe('prompt-editor');
    await press('{F6}');
    expect(document.activeElement!.textContent).toBe('File 0');
    await press('{Shift>}{F6}{/Shift}', '{Enter}');
    expect(menu).toHaveBeenCalledOnce();
    await press('{Shift>}{F6}{/Shift}', 'j', '{Enter}');
    expect(opened).toHaveBeenCalledOnce();
  });

  it('in an agent conversation Enter opens the menu its bubble has, and unfolds a row that has none', async () => {
    const menu = vi.fn((event: Event) => event.preventDefault()), unfold = vi.fn();
    composer().insertAdjacentHTML('beforebegin', `<div data-agent-conversation>
      <div data-row-kind="agent-activity" data-item-id="work"><button aria-expanded="false">8s</button></div>
      <div data-row-kind="message" data-item-id="said"><button>Copy</button><div data-user-card="said">Done</div></div></div>`);
    $('[data-user-card]').addEventListener('contextmenu', menu);
    $('[data-item-id="work"] button').addEventListener('click', unfold);
    await press('{F6}', '{F6}', '{F6}', '{Enter}');
    expect(menu).toHaveBeenCalledOnce();
    expect($('[data-keyboard-row]').textContent).toBe('Done');
    await press('k', '{Enter}');
    expect(unfold).toHaveBeenCalledOnce();
    expect(menu).toHaveBeenCalledOnce();
    expect((document.activeElement as HTMLElement).dataset.itemId).toBe('work');
  });
});

describe('typing stays typing', () => {
  it('in the message box, and after a click on blank space', async () => {
    composer().focus();
    await press('jk8J');
    expect(composer().textContent).toBe('jk8J');
    await userEvent.click($('[data-msg-id="m0"]'));
    await press('j');
    expect(at()).toBe('prompt-editor');
    expect(composer().textContent).toHaveLength(5);
  });

  it('Space opens a focused attachment once and leaves the draft alone', async () => {
    const button = $('[data-msg-id="m0"]').appendChild(document.createElement('button'));
    button.textContent = 'Notes.md';
    const open = vi.fn();
    button.addEventListener('click', open);
    button.focus();
    await press(' ');
    expect(open).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(button);
    expect(composer().textContent).toBe('');
  });

  it('an input method composing is left alone, on a row too', async () => {
    await press('{F6}');
    const row = document.activeElement!;
    const composing = new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', isComposing: true, keyCode: 229, bubbles: true, cancelable: true, composed: true });
    row.dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(row);
    await press('j');
    expect(at()).toBe('a1');
  });

  it('in a terminal: letters, Ctrl+[ and Ctrl+] are its own, F6 and Shift+Escape lead out', async () => {
    $('#right').innerHTML = '<div class="xterm"><textarea class="xterm-helper-textarea"></textarea></div>';
    const terminal = $('.xterm-helper-textarea') as HTMLTextAreaElement;
    const own: string[] = [];
    terminal.addEventListener('keydown', (event) => { if (!dispatchKey(event, 'terminal')) own.push(event.key); event.stopPropagation(); });
    await press('{Shift>}{F6}{/Shift}');
    expect(document.activeElement).toBe(terminal);
    own.length = 0;
    await press('jk', '{Control>}[[{/Control}', '{Control>}]{/Control}');
    expect(own.filter((key) => key.length === 1)).toEqual(['j', 'k', '[', ']']);
    expect(terminal.value).toBe('jk');
    await press('{Shift>}{Escape}{/Shift}');
    expect(at()).toBe('prompt-editor');
    terminal.focus();
    await press('{Shift>}{F6}{/Shift}');
    expect(at()).toBe('m8');
  });
});

describe('back to the message box', () => {
  it.each([
    ['a topic', () => press('{F6}', '{F6}')],
    ['an agent', () => press('{F6}', 'j')],
    ['a message', () => press('{F6}', '{F6}', '{F6}')],
    ['a listed file', () => press('{Shift>}{F6}{/Shift}')],
    ['the code editor', async () => { $('#right').innerHTML = '<div class="cm-editor"><div class="cm-content" contenteditable="true">code</div></div>'; $('.cm-content').focus(); }],
    ['nothing', async () => { (document.activeElement as HTMLElement).blur(); }],
  ])('Shift+Escape from %s', async (_, go) => {
    await go();
    await press('{Shift>}{Escape}{/Shift}');
    expect(at()).toBe('prompt-editor');
    expect(screen.querySelector('.gg-region-edge')).toBeNull();
  });

  describe('a press that leaves focus on the lit message', () => {
    /** A sidebar's resize handle: as PanelResizeHandle, its drag starts on pointerdown, which keeps focus where it was. */
    const resizeHandle = () => {
      const handle = $('[data-region="inner-sidebar"]').appendChild(document.createElement('div'));
      handle.dataset.panelResizeHandle = '';
      handle.tabIndex = 0;
      handle.style.cssText = 'height:40px;width:4px';
      handle.addEventListener('pointerdown', (event) => event.preventDefault());
      return handle;
    };

    it.each([
      ['on a sidebar\'s resize handle', async () => { await userEvent.click(resizeHandle()); }],
      ['on another list\'s scrollbar', async () => onAgentScrollbar()],
    ])('%s keeps its ring: k walks on and types nothing', async (_, pressIt) => {
      composer().focus();
      await press('{Escape}');
      expect(at()).toBe('m8');
      await pressIt();
      await new Promise((done) => setTimeout(done, 50));
      expect(at()).toBe('m8');
      expect(screen.querySelector('[data-keyboard-row]')).not.toBeNull();
      await press('k');
      expect(at()).toBe('m7');
      expect(composer().textContent).toBe('');
    });

    it.each([
      ['the message list\'s own scrollbar, then the topics list\'s', true],
      ['the topics list\'s scrollbar, then the message list\'s own', false],
    ])('a real drag on %s keeps its ring: k walks on', async (_, ownFirst) => {
      // As in the app, the surface round the lists takes focus (tabindex -1): a press on a bar gives it focus.
      (screen.firstElementChild as HTMLElement).tabIndex = -1;
      const topics = $('[data-inner-sidebar-section="topics"]');
      topics.style.cssText += ';height:40px;overflow-y:auto';
      const messages = $('[data-screen-block="b"] [data-pane-content]');
      messages.style.cssText += ';height:120px;overflow-y:auto';
      composer().focus();
      await press('{Escape}');
      expect(at()).toBe('m8');
      for (const list of ownFirst ? [messages, topics] : [topics, messages]) {
        const from = list.scrollTop;
        await (await onBar(list)).release(from > 0 ? -20 : 20);
        expect(list.scrollTop).not.toBe(from);
      }
      expect(screen.querySelector('[data-keyboard-row]')).not.toBeNull();
      await press('k');
      expect(at()).toBe('m7');
      expect(composer().textContent).toBe('');
    });

    it.each([
      ['right after the press', true],
      ['after the drag', false],
    ])('a Tab %s while a scrollbar is held keeps the focus it moved to, and the ring goes', async (_, early) => {
      (screen.firstElementChild as HTMLElement).tabIndex = -1;
      const topics = $('[data-inner-sidebar-section="topics"]');
      topics.style.cssText += ';height:40px;overflow-y:auto';
      composer().focus();
      await press('{Escape}');
      expect(at()).toBe('m8');
      const held = await onBar(topics, early ? 'Tab' : undefined);
      // A late Tab can scroll t0 back into view. Measure before the key's default action,
      // without splitting the real move → Tab → mouse-up into separate browser commands.
      let beforeTab = 0;
      const measure = (event: KeyboardEvent) => {
        if (event.key === 'Tab') beforeTab = topics.scrollTop;
      };
      if (!early) document.addEventListener('keydown', measure, true);
      try {
        await held.release(20, early ? undefined : 'Tab');
      } finally {
        if (!early) document.removeEventListener('keydown', measure, true);
      }
      expect(early ? topics.scrollTop : beforeTab).toBeGreaterThan(0);
      expect(at()).toBe('t0');
      expect(screen.querySelector('[data-keyboard-row]')).toBeNull();
    });

    it('Tab away and Shift+Tab back to the held list keeps focus there, and the ring goes', async () => {
      const topics = $('[data-inner-sidebar-section="topics"]');
      topics.style.cssText += ';height:40px;overflow-y:auto';
      topics.tabIndex = 0;
      composer().focus();
      await press('{Escape}');
      expect(at()).toBe('m8');
      const held = await onBar(topics, 'Tab');
      expect(at()).toBe('t0');
      await press('{Shift>}{Tab}{/Shift}');
      expect(document.activeElement).toBe(topics);
      await held.release(20);
      expect(document.activeElement).toBe(topics);
      expect(screen.querySelector('[data-keyboard-row]')).toBeNull();
    });

    it('a click back on the message the keyboard left gives typing back to the box', async () => {
      composer().focus();
      await press('{Escape}', 'k');
      expect(at()).toBe('m7');
      await userEvent.click($('[data-msg-id="m8"] [data-message-bubble]'));
      await new Promise((done) => setTimeout(done, 50));
      expect(screen.querySelector('[data-keyboard-row]')).toBeNull();
      await press('xk');
      expect(composer().textContent).toBe('xk');
    });
  });

  it('Escape in it goes to the newest message', async () => {
    composer().focus();
    await press('{Escape}');
    expect(at()).toBe('m8');
    await press('k');
    expect(at()).toBe('m7');
  });

  it('leaves the pop-out composer in its own document, after dismissing suggestions', () => {
    const frame = screen.appendChild(document.createElement('iframe'));
    const doc = frame.contentDocument!;
    doc.body.innerHTML = SCREEN;
    const stop = bridgeHotkeys(doc);
    try {
      const box = doc.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!;
      box.focus();
      box.setAttribute('aria-expanded', 'true');
      box.addEventListener('keydown', event => { box.removeAttribute('aria-expanded'); event.preventDefault(); });
      const escape = () => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      escape();
      expect(doc.activeElement).toBe(box);
      escape();
      expect(doc.activeElement).toBe(doc.querySelector('[data-msg-id="m8"]'));
      expect(document.activeElement).toBe(frame);
    } finally {
      stop();
      frame.remove();
    }
  });

  it('leaves Escape to the pop-out editor with Vim navigation disabled', async () => {
    saved.keyboard = {};
    await act(async () => root.render(<><KeyboardDispatcher /><AppKeyboardShortcuts /><SessionKeyboardNavListener /></>));
    const frame = screen.appendChild(document.createElement('iframe'));
    const doc = frame.contentDocument!;
    doc.body.innerHTML = SCREEN;
    const stop = bridgeHotkeys(doc);
    try {
      const box = doc.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!;
      box.focus();
      const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      box.dispatchEvent(key);
      expect(key.defaultPrevented).toBe(false);
      expect(doc.activeElement).toBe(box);
    } finally { stop(); frame.remove(); }
  });

  it('mounts the latest message before leaving a composer above a virtualized history', async () => {
    const pane = $('[data-screen-block] [data-pane-content]');
    const box = composer();
    const host = document.createElement('div');
    host.style.cssText = 'height:320px;width:400px;position:relative';
    pane.replaceChildren(host, box);
    const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 0, agentConversation: true } });
    const state = createChatState(context);
    const view = createChatView({ context, state, parent: host, stickToBottom: false });
    try {
      state.transcript.history.seed(Array.from({ length: 100 }, (_, seq): TranscriptTurn => ({
        id: `turn-${seq}`, seq, initiator: 'user',
        items: [{ kind: 'message', id: `user-${seq}`, seq: 0, role: 'user', text: `Prompt ${seq}` }],
      })));
      const latest = '[data-row-kind][data-item-id="user-99"]';
      await until('the transcript mounts', () => !!host.querySelector('[data-row-kind]'));
      view.scrollToTop();
      await until('the newest message is outside the mounted range', () => !!host.querySelector('[data-item-id="user-0"]') && !host.querySelector(latest));
      box.focus();
      await press('{Escape}');
      await until('Escape focuses the actual newest message', () => document.activeElement?.matches(latest) === true);
    } finally {
      view.dispose();
      state.dispose();
      context.dispose();
    }
  });

  describe('Escape over a chat that holds an older stretch, with its latest page read slowly', () => {
    /** g1–g2 drawn, newer ones behind the chat's "back to latest"; `release` is the latest page arriving. */
    const olderStretch = () => {
      const pane = $('[data-screen-block] [data-pane-content]');
      const box = composer();
      const list = document.createElement('div');
      list.dataset.unreadStreamSurface = 'main';
      list.style.cssText = 'height:200px;overflow:auto';
      const row = (id: string) => {
        const line = document.createElement('div');
        line.dataset.msgId = id;
        line.innerHTML = `<div data-message-bubble>${id}</div>`;
        return line;
      };
      list.append(row('g1'), row('g2'));
      const notice = document.createElement('div');
      notice.dataset.testid = 'chat-tail-notice';
      notice.textContent = 'Back to latest';
      pane.replaceChildren(list, notice, box);
      return () => {
        notice.remove();
        list.append(row('g3'), row('g4'));
        list.scrollTop = list.scrollHeight;
      };
    };
    const twoFrames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));

    it('with nothing pressed meanwhile, lands on the newest message once the page is in', async () => {
      const release = olderStretch();
      composer().focus();
      await press('{Escape}');
      expect(at()).toBe('prompt-editor');
      release();
      await until('the newest message takes the keyboard', at, (row) => row === 'g4');
      await press('k');
      expect(at()).toBe('g3');
    });

    it('a modifier pressed alone meanwhile leaves the handoff in place', async () => {
      const release = olderStretch();
      composer().focus();
      await press('{Escape}', '{Shift}');
      release();
      await until('the newest message takes the keyboard', at, (row) => row === 'g4');
      await press('k');
      expect(at()).toBe('g3');
      expect(composer().textContent).toBe('');
    });

    it('a drag on another list\'s scrollbar meanwhile leaves the handoff in place', async () => {
      const release = olderStretch();
      composer().focus();
      await press('{Escape}');
      onAgentScrollbar();
      release();
      await until('the newest message takes the keyboard', at, (row) => row === 'g4');
      await press('k');
      expect(at()).toBe('g3');
      expect(composer().textContent).toBe('');
    });

    it('a press on a sidebar\'s resize handle meanwhile leaves the handoff in place', async () => {
      const release = olderStretch();
      const handle = $('[data-region="inner-sidebar"]').appendChild(document.createElement('div'));
      handle.dataset.panelResizeHandle = '';
      handle.style.cssText = 'height:40px;width:4px';
      handle.tabIndex = 0;
      // As PanelResizeHandle: its drag starts on pointerdown, which keeps focus where it was.
      handle.addEventListener('pointerdown', (event) => event.preventDefault());
      composer().focus();
      await press('{Escape}');
      await userEvent.click(handle);
      release();
      await until('the newest message takes the keyboard', at, (row) => row === 'g4');
      await press('k');
      expect(at()).toBe('g3');
      expect(composer().textContent).toBe('');
    });

    it('a right press there meanwhile drops the handoff', async () => {
      const release = olderStretch();
      composer().focus();
      await press('{Escape}');
      onAgentScrollbar('right');
      const after = document.activeElement;
      release();
      for (let n = 0; n < 6; n++) await twoFrames();
      expect(document.activeElement).toBe(after);
      expect(at()).not.toBe('g4');
    });

    it('Tab meanwhile drops the handoff', async () => {
      const release = olderStretch();
      composer().focus();
      await press('{Escape}', '{Tab}');
      const after = document.activeElement;
      release();
      for (let n = 0; n < 6; n++) await twoFrames();
      expect(document.activeElement).toBe(after);
      expect(at()).not.toBe('g4');
    });

    it.each([
      ['clicking back into the box and typing', true],
      ['typing on in the box', false],
    ])('%s meanwhile keeps the keyboard in the box', async (_, clickBack) => {
      const release = olderStretch();
      composer().focus();
      await press('{Escape}');
      if (clickBack) await userEvent.click(composer());
      await press('x');
      release();
      for (let n = 0; n < 6; n++) await twoFrames();
      await press('y');
      expect(at()).toBe('prompt-editor');
      expect(composer().textContent).toBe('xy');
    });
  });

  describe('in a popped-out window, Escape over a chat whose latest page is read slowly', () => {
    /** The screen in its own window's document; Escape has left its box and waits for g3–g4 behind "back to latest". */
    const poppedOut = () => {
      const frame = screen.appendChild(document.createElement('iframe'));
      frame.style.cssText = 'width:900px;height:500px';
      const doc = frame.contentDocument!;
      const view = doc.defaultView as typeof window;
      doc.body.innerHTML = SCREEN;
      const stop = bridgeHotkeys(doc);
      const box = doc.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!;
      const list = doc.createElement('div');
      list.dataset.unreadStreamSurface = 'main';
      list.style.cssText = 'height:200px;overflow:auto';
      const row = (id: string) => {
        const line = doc.createElement('div');
        line.dataset.msgId = id;
        line.innerHTML = `<div data-message-bubble>${id}</div>`;
        return line;
      };
      list.append(row('g1'), row('g2'));
      const notice = doc.createElement('div');
      notice.dataset.testid = 'chat-tail-notice';
      notice.textContent = 'Back to latest';
      doc.querySelector('[data-screen-block] [data-pane-content]')!.replaceChildren(list, notice, box);
      box.focus();
      box.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      const release = () => {
        notice.remove();
        list.append(row('g3'), row('g4'));
        list.scrollTop = list.scrollHeight;
      };
      return { doc, view, box, release, close: () => { stop(); frame.remove(); } };
    };
    const lands = async ({ doc, box, release, close }: ReturnType<typeof poppedOut>) => {
      try {
        release();
        await until('the newest message takes the keyboard', () => doc.activeElement?.getAttribute('data-msg-id'), (id) => id === 'g4');
        expect(box.textContent).toBe('');
      } finally {
        close();
      }
    };

    it('a drag on another list\'s scrollbar there leaves the handoff in place', async () => {
      const popped = poppedOut();
      onAgentScrollbar('left', popped.doc);
      await lands(popped);
    });

    it('a press on a sidebar\'s resize handle there leaves the handoff in place', async () => {
      const popped = poppedOut();
      const handle = popped.doc.querySelector('[data-region="inner-sidebar"]')!.appendChild(popped.doc.createElement('div'));
      handle.dataset.panelResizeHandle = '';
      handle.style.cssText = 'height:40px;width:4px';
      const box = handle.getBoundingClientRect();
      handle.dispatchEvent(new popped.view.PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, composed: true, isPrimary: true, pointerType: 'mouse', button: 0, buttons: 1,
        clientX: box.left + 2, clientY: box.top + 20,
      }));
      await lands(popped);
    });
  });

  it("a chat's message box, floating over the end of its messages, works as an agent's does", async () => {
    const pane = $('[data-screen-block] [data-pane-content]');
    const box = composer();
    box.dataset.testid = 'chat-composer';
    pane.setAttribute('data-chat-dock-column', 'b');
    const dock = pane.appendChild(document.createElement('div'));
    dock.setAttribute('data-chat-bottom-dock', '');
    const card = dock.appendChild(document.createElement('div'));
    card.append(box);
    await press('{Shift>}{Escape}{/Shift}');
    expect(at()).toBe('chat-composer');
    await press('{Escape}');
    expect(at()).toBe('m8');
  });

  it('Escape on an open @ or / list closes only that list', async () => {
    composer().focus();
    composer().setAttribute('aria-expanded', 'true');
    composer().addEventListener('keydown', () => composer().removeAttribute('aria-expanded'), { once: true });
    await press('{Escape}');
    expect(at()).toBe('prompt-editor');
    await press('{Escape}');
    expect(at()).toBe('m8');
  });

  it('a message gets the keyboard back when its menu closes', async () => {
    composer().focus();
    await press('{Escape}');
    expect($('[data-msg-id="m8"]').tabIndex).toBe(0);
    await press('k');
    expect($('[data-msg-id="m8"]').tabIndex).toBe(-1);
  });

  it('a message keeps the keyboard after a dialog opened from its menu closes and leaves focus nowhere', async () => {
    await press('{Shift>}{F6}{/Shift}', '{Shift>}{F6}{/Shift}', 'k');
    expect(at()).toBe('m7');
    (document.activeElement as HTMLElement).blur();
    await press('k');
    expect(at()).toBe('m6');
    expect(composer().textContent).toBe('');
    // Deleted there: on to the newest message, still in the list.
    $('[data-msg-id="m6"]').remove();
    expect(document.activeElement).toBe(document.body);
    await press('j');
    expect(at()).toBe('m8');
  });

  it('a modal keeps the keys', async () => {
    const sheet = document.body.appendChild(document.createElement('div'));
    sheet.setAttribute('aria-modal', 'true');
    await press('{F6}', '{Shift>}{Escape}{/Shift}');
    expect(document.activeElement).toBe(document.body);
    sheet.remove();
  });
});

describe('keys the user changed', () => {
  it('a key of their own walks; a cleared one is off, F6 with it', async () => {
    saved.keyboard = { vimNavigation: true, 'app.focusNextPane': 'Alt+J', 'app.focusPreviousPane': null };
    await act(async () => root.render(<><KeyboardDispatcher key="own" /><AppKeyboardShortcuts /><SessionKeyboardNavListener /></>));
    await press('{Shift>}{F6}{/Shift}', next);
    expect(document.activeElement).toBe(document.body);
    await press('{Alt>}j{/Alt}');
    expect(at()).toBe('a0');
  });
});
