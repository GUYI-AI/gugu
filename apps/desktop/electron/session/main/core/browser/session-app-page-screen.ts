import type { ProjectionFrame, ProjectionHostPacket, ProjectionInput } from '@shared/extensions/projection-protocol';
import type { SessionAppPageControl, SessionAppPageControlResult, SessionAppPageState } from '@shared/browser-session-app-page';
import { PROJECTION_COPY_LENGTH } from '@shared/extensions/projection-ask';
import { randomUUID } from 'node:crypto';
import { AppProjections } from '../app-pages/projection-resources';
import { pageCopyScript } from '@shared/browser-page-copy';
import type { SessionAppPageScreenTarget } from './server-session-browser';

/**
 * #1607 node 5 — a task's page, seen and taken over from another of the person's computers.
 *
 * The page is gugu's own (on a Gugu server, a page of the account's headless Chromium): on the person's own computer it
 * shows in the built-in browser tab and they click into it directly; from another computer the same tab shows its live
 * picture and their input goes to the page directly too. No App is involved. Pictures are requested from the existing page
 * capture API, paced by the shared projection rules: one picture in flight until the viewer showed it, input
 * only against the picture they saw, held keys and buttons released when a viewer leaves.
 */
const screens = new AppProjections(() => {});
/** The projection principal of a task's page: gugu's own, not an App's. */
const SESSION_APP_PAGE = 'gugu:task-page';

type Resize = Extract<SessionAppPageControl, { action: 'resize' }>;
type Open = { sessionId: string; id: string; viewers: number; page: SessionAppPageScreenTarget; close(): Promise<void>;
  /** The size each viewer gave the page, the latest last. A viewer that leaves takes its size with it. */
  sizes: Map<object, Resize>;
  /** A viewer is about to connect: it has no picture yet, so the next `refresh` paints one at once. */
  connecting(): void };
const open = new WeakMap<object, Promise<Open>>();

type CdpInput = { method: 'Input.dispatchMouseEvent' | 'Input.dispatchKeyEvent' | 'Input.insertText'; params: Record<string, unknown> };
const MODIFIER_BITS = { alt: 1, control: 2, meta: 4, shift: 8 } as const;
const BUTTON_BITS = { left: 1, right: 2, middle: 4 } as const;
/** Keys that type nothing, by their DOM `key`: the virtual key code Chromium needs to act on them. */
const KEY_CODES: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, Shift: 16, Control: 17, Alt: 18, Escape: 27, ' ': 32, PageUp: 33, PageDown: 34, End: 35,
  Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, Meta: 91,
};

/** What is held down per viewer, so leaving releases exactly that. */
export type HeldInput = { buttons: Set<'left' | 'middle' | 'right'>; keys: Set<string>; pointer?: { x: number; y: number } };

/** One person's input, as Chromium input on the page's CSS pixels (the frame's input space). */
export function sessionAppPageInput(input: ProjectionInput, frame: Pick<ProjectionFrame, 'width' | 'height'>, held: HeldInput): CdpInput[] {
  const modifiers = ('modifiers' in input ? input.modifiers ?? [] : []).reduce((bits, name) => bits | MODIFIER_BITS[name], 0);
  const at = (x: number, y: number) => ({ x: Math.round(x * frame.width * 100) / 100, y: Math.round(y * frame.height * 100) / 100 });
  const buttons = () => [...held.buttons].reduce((bits, name) => bits | BUTTON_BITS[name], 0);
  switch (input.kind) {
    case 'pointer': {
      held.pointer = at(input.x, input.y);
      if (input.action === 'down') held.buttons.add(input.button);
      if (input.action === 'up') held.buttons.delete(input.button);
      const type = input.action === 'move' ? 'mouseMoved' : input.action === 'down' ? 'mousePressed' : 'mouseReleased';
      return [{ method: 'Input.dispatchMouseEvent', params: { type, ...at(input.x, input.y), modifiers, buttons: buttons(),
        button: input.action === 'move' ? ([...held.buttons][0] ?? 'none') : input.button, ...(input.action === 'move' ? {} : { clickCount: input.clicks ?? 1 }) } }];
    }
    case 'wheel':
      return [{ method: 'Input.dispatchMouseEvent', params: { type: 'mouseWheel', ...at(input.x, input.y), modifiers, deltaX: input.deltaX, deltaY: input.deltaY } }];
    case 'key':
      return sessionAppPageKeyInput(input, modifiers, held);
    case 'text':
      return [{ method: 'Input.insertText', params: { text: input.text } }];
  }
}

function sessionAppPageKeyInput(input: Extract<ProjectionInput, { kind: 'key' }>, modifiers: number, held: HeldInput): CdpInput[] {
  if (input.action === 'down') held.keys.add(input.key); else held.keys.delete(input.key);
  const code = KEY_CODES[input.key] ?? (input.key.length === 1 ? input.key.toUpperCase().charCodeAt(0) : undefined);
  // Enter acts (submits a form, adds a line) through the character it types: a key-down without it does nothing.
  // Everything else that types arrives as text; the rest acts on its key code alone.
  const typed = input.action === 'down' && input.key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : null;
  // The editing shortcuts are the browser's menu's on some systems, which this key does not pass: named, they are done.
  const chord = input.action === 'down' && (modifiers & (MODIFIER_BITS.control | MODIFIER_BITS.meta)) && !(modifiers & MODIFIER_BITS.alt);
  const letter = chord ? input.key.toLowerCase() : '';
  const command = letter === 'a' ? 'selectAll' : letter === 'y' ? 'redo' : letter === 'z' ? (modifiers & MODIFIER_BITS.shift ? 'redo' : 'undo') : undefined;
  return [{ method: 'Input.dispatchKeyEvent', params: { type: input.action === 'down' ? (typed ? 'keyDown' : 'rawKeyDown') : 'keyUp', key: input.key, modifiers,
    ...(code === undefined ? {} : { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }), ...typed, ...(command ? { commands: [command] } : {}) } }];
}

/**
 * Copy and cut, by any of their keys (Ctrl/Cmd+C or Insert; Ctrl/Cmd+X, Shift+Delete): what is taken goes to the
 * clipboard of who pressed, not to this computer's.
 */
function takesCopy(input: ProjectionInput): 'copy' | 'cut' | null {
  if (input.kind !== 'key' || input.action !== 'down') return null;
  const held = input.modifiers ?? [];
  if (held.includes('alt')) return null;
  const command = held.includes('control') || held.includes('meta'), shift = held.includes('shift');
  const key = input.key.toLowerCase();
  if (command && !shift) return key === 'c' || key === 'insert' ? 'copy' : key === 'x' ? 'cut' : null;
  return shift && !command && key === 'delete' ? 'cut' : null;
}

/** Releases for everything a viewer still holds. */
export function releaseHeld(held: HeldInput): CdpInput[] {
  const out: CdpInput[] = [];
  // Where the pointer was last: a drag cut short ends there, not at the page's corner.
  for (const button of held.buttons) out.push({ method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased', ...(held.pointer ?? { x: 0, y: 0 }), button, buttons: 0, clickCount: 1 } });
  for (const key of held.keys) out.push({ method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key } });
  held.buttons.clear(); held.keys.clear();
  return out;
}

async function openScreen(sessionId: string, page: SessionAppPageScreenTarget): Promise<Open> {
  const held = new Map<string, HeldInput>();
  let sequence = 0;
  let starting: Promise<void> | null = null;
  let stopping: Promise<void> | null = null, connecting = false;
  let offFeedback = () => {};
  const asking: { prompts?: ReturnType<NonNullable<SessionAppPageScreenTarget['prompts']>> } = {};
  const start = () => {
    starting = page.startScreen(frame => {
      if (stopping) return;
      const number = ++sequence;
      const target = frame.feedback?.target;
      handle.publish({ sequence: number, width: frame.width, height: frame.height, mime: 'image/jpeg', data: frame.data,
        ...(target ? { target } : {}) });
      if (frame.feedback) {
        const { target: _target, ...feedback } = frame.feedback;
        handle.present({ ...feedback, frame: { sequence: number, width: frame.width, height: frame.height, target } });
      } else handle.present(null);
    });
    void starting.catch(() => { void close(); });
  };
  // An input waits for the one before it to have left, which for a copy is after the page said what there is to take.
  let turn: Promise<unknown> = Promise.resolve();
  const handle = screens.open({ extensionId: SESSION_APP_PAGE, sessionId }, {
    // Every page takes its commands in the order they are sent, so none waits for the answer to the one before.
    ordered: true,
    async input(input, { frame, viewer, tell }) {
      const own = held.get(viewer) ?? { buttons: new Set(), keys: new Set() };
      held.set(viewer, own);
      const copying = takesCopy(input);
      let answered: Promise<unknown> | undefined;
      const left = turn.then(async () => {
        if (copying) {
          const taken = await page.inFocus(pageCopyScript(copying === 'cut', PROJECTION_COPY_LENGTH));
          // With nothing to take the key is the page's own, as Ctrl+C is a web terminal's.
          if (taken === null || typeof taken === 'string' && taken) {
            // A page that named its own text may name more than is carried.
            tell({ id: randomUUID(), kind: 'copy', text: taken && taken.length <= PROJECTION_COPY_LENGTH ? taken : null });
            return;
          }
        }
        answered = Promise.all(sessionAppPageInput(input, frame, own).map(command => page.input(command.method, command.params)));
        answered.catch(() => {});
      });
      turn = left.catch(() => {});
      await left;
      await answered;
    },
    async disconnect(viewer) {
      // What this viewer pressed has to have left before it can be let go.
      await turn;
      const own = held.get(viewer);
      held.delete(viewer);
      // All at once, as in input(): one the page does not answer must not hold the next back until someone presses again.
      if (own) await Promise.all(releaseHeld(own).map(command => page.input(command.method, command.params).catch(() => {})));
    },
    // A new viewer gets the current picture: starting the screencast again paints it at once. After a viewer acknowledges
    // a picture nothing is captured: Chrome sends the next frame when the page paints (@@@page-frames). Restarting on
    // every acknowledgement made Chrome repaint a standing page ~25 times a second and held scrolling to ~5 frames.
    refresh: () => { if (!connecting) return; connecting = false; start(); },
    answer: (id, choice) => asking.prompts?.answer(id, choice),
    async close() { offFeedback(); asking.prompts?.end(); await stop(); await starting?.catch(() => {}); },
  });
  asking.prompts = page.prompts?.(value => !handle.isClosing() && handle.ask(value));
  // The page has one capture. It stops here and now, before what the viewers held is released: a page that is busy can leave
  // that release unanswered, and a stop that came after it would end the capture of the next viewer's screen.
  const stop = () => stopping ??= page.stopScreen();
  const close = () => { void stop().catch(() => {}); return handle.close(); };
  // A moved cursor never decorates the previous picture; the capture paints the page again with it (@@@page-frames).
  offFeedback = page.feedback?.subscribe(() => handle.present(null)) ?? (() => {});
  page.once('destroyed', () => { void close(); });
  return { sessionId, id: handle.id, viewers: 0, page, close, sizes: new Map(), connecting: () => { connecting = true; } };
}

/**
 * Watch a task's page for another computer. `page` finds the task's existing page; watching never opens one. The last
 * viewer leaving stops the screencast.
 */
export async function connectSessionAppPageScreen(sessionId: string, page: () => Promise<SessionAppPageScreenTarget | null>,
  send: (packet: ProjectionHostPacket) => void, state: (state: SessionAppPageState) => void = () => {}, presentation = false,
): Promise<{ receive(packet: unknown): Promise<void>; control(control: SessionAppPageControl): Promise<SessionAppPageControlResult>; close(): void | Promise<void> }> {
  // Resolve the authorized page on every connection: a session can move to a different tab.
  const target = await page();
  if (!target || target.isDestroyed()) throw Object.assign(new Error('This task has no browser page'), { code: 'not-found' });
  const surface = target.surface ?? target;
  let entry = open.get(surface);
  if (!entry) {
    entry = openScreen(sessionId, target);
    open.set(surface, entry);
    void entry.catch(() => { if (open.get(surface) === entry) open.delete(surface); });
  }
  const screen = await entry;
  let viewer: ReturnType<AppProjections['connect']>;
  try {
    screen.connecting();
    viewer = screens.connect({ extensionId: SESSION_APP_PAGE, sessionId: screen.sessionId }, screen.id, { transport: 'device', presentation, send, onClose: () => () => {} });
  } catch (error) {
    // The page went away since: the next watch opens it afresh.
    if (open.get(surface) === entry) open.delete(surface);
    throw error;
  }
  screen.viewers += 1;
  let closed = false;
  // The toolbar there: where the page is, its title, whether it is loading, whether it can go back or forward.
  const report = () => state(screen.page.state());
  screen.page.on('state', report);
  report();
  const self = {};
  return {
    receive: viewer.receive,
    control: (control) => {
      if (control.action === 'resize') { screen.sizes.delete(self); screen.sizes.set(self, control); }
      return screen.page.control(control);
    },
    close() {
      if (closed) return;
      closed = true;
      screen.page.off('state', report);
      viewer.close();
      screen.viewers -= 1;
      // Those still watching get the latest of their own sizes back; the last to leave takes the screen down with it.
      const held = screen.sizes.delete(self) ? [...screen.sizes.values()].pop() : undefined;
      if (held && screen.viewers > 0) void screen.page.control(held).catch(() => {});
      if (screen.viewers === 0 && open.get(surface) === entry) {
        open.delete(surface);
        void screen.close().catch(() => {});
      }
    },
  };
}
