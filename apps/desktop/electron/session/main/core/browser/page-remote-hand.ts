import { randomUUID } from 'node:crypto';
import type { InputEvent, WebContents } from 'electron';
import type { ProjectionAsk } from '@shared/extensions/projection-ask';
import { log } from '@main/lib/logger';
import { borrowDebugger, endDebuggerBorrow } from './page-debugger';

/**
 * @@@remote-hand - A tab a viewer on another computer is acting on: what it would open on this screen goes to that viewer,
 * or is not opened. The page is theirs from their press until this computer's person (or its agent) presses, types or
 * scrolls on it. Electron reports the input we inject while the injecting call runs, which tells them apart. A page holding
 * a dialog takes no input and reports no `input-event`; a mouse press on it still shows as `before-mouse-event`.
 */
type Question = ProjectionAsk extends infer Ask ? Ask extends ProjectionAsk ? Omit<Ask, 'id'> : never : never;
type Hand = {
  ask(value: ProjectionAsk | null): boolean;
  theirs: boolean;
  injecting: number;
  /** The dialog or menu they have not answered; `null` back means nobody there will. */
  waiting: { id: string; answered(choice: string | null): void } | null;
};
const hands = new WeakMap<WebContents, Hand>();

const PRESSES = new Set<InputEvent['type']>(['mouseDown', 'rawKeyDown', 'keyDown', 'mouseWheel', 'touchStart']);
const PRINT_ASKED = 'gugu:page-print-asked';
// The print box opens from inside the page and Electron tells no one of it, so the page's `print` is stood in for.
const HOLD_PRINT = `(() => { if (window.print.guguReal) return; const real = window.print;
  window.print = Object.assign(() => console.debug('${PRINT_ASKED}'), { guguReal: real }) })()`;
const GIVE_PRINT_BACK = '(() => { if (window.print.guguReal) window.print = window.print.guguReal })()';

function inEveryFrame(page: WebContents, code: string): Promise<unknown> {
  return Promise.all(page.mainFrame.framesInSubtree.map(frame => frame.executeJavaScript(code).catch(() => {})));
}
const chooser = (page: WebContents, enabled: boolean) => page.debugger.isAttached()
  ? page.debugger.sendCommand('Page.enable').then(() => page.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled })) : Promise.resolve();
/** Not waited for past this: a page busy in its own dialog or script answers late. */
async function soon(work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work.catch((error: unknown) => log.warn('A watched page was not prepared', { error: String(error) })),
    new Promise<void>(resolve => { timer = setTimeout(resolve, 500); })]);
  clearTimeout(timer);
}

/** Whether the input Electron is reporting on this page is a viewer's, not this computer's. */
export const remoteInputNow = (page: WebContents): boolean => !!hands.get(page)?.injecting;

/** Whether this page is now acted on from another computer. */
export const remotePersonActs = (page: WebContents): boolean => !!hands.get(page)?.theirs;

/**
 * Ask whoever acts on this page from another computer. `null`: nobody does, show it here. Otherwise the question is
 * theirs, and the answer takes it back.
 */
export function askRemotePerson(page: WebContents, question: Question, answered?: (choice: string | null) => void): (() => void) | null {
  const hand = hands.get(page);
  if (!hand?.theirs) return null;
  const id = randomUUID();
  if (!hand.ask({ ...question, id } as ProjectionAsk)) return null;
  if (answered) hand.waiting = { id, answered };
  return () => {
    if (hand.waiting?.id !== id) return;
    hand.waiting = null;
    hand.ask(null);
  };
}

/** While a tab is watched: `ask` sends a question to the viewer acting on it, false when there is none. */
export function holdRemoteHand(page: WebContents, ask: (value: ProjectionAsk | null) => boolean) {
  const hand: Hand = { ask, theirs: false, injecting: 0, waiting: null };
  hands.set(page, hand);
  // Once the watch is over, what was still on its way acts on nothing: nobody is left to let go of what it would hold.
  let ended = false;
  const watched = () => { if (ended) throw new Error('This tab is no longer watched'); };
  const back = () => {
    if (!hand.theirs) return;
    hand.theirs = false;
    const waiting = hand.waiting;
    hand.waiting = null;
    if (waiting) { hand.ask(null); waiting.answered(null); }
    if (page.isDestroyed()) return;
    void chooser(page, false).catch(() => {});
    void inEveryFrame(page, GIVE_PRINT_BACK);
  };
  const pressedHere = (_event: unknown, input: InputEvent) => { if (!hand.injecting && PRESSES.has(input.type)) back(); };
  const debuggerSaid = (_event: unknown, method: string) => {
    if (method === 'Page.fileChooserOpened') askRemotePerson(page, { kind: 'file' });
  };
  const consoleSaid = (event: { message: string }) => { if (event.message === PRINT_ASKED) askRemotePerson(page, { kind: 'print' }); };
  const loaded = () => { if (hand.theirs) void inEveryFrame(page, HOLD_PRINT); };
  // Whether the attached debugger was told to keep the file box off this screen; a new attachment has to be told again.
  let armed = false;
  const detached = () => { armed = false; };
  page.on('input-event', pressedHere).on('before-mouse-event', pressedHere).on('console-message', consoleSaid)
    .on('did-frame-finish-load', loaded);
  page.debugger.on('message', debuggerSaid).on('detach', detached);
  return {
    /** The viewer is about to act: whatever it sets off is theirs. */
    async take(): Promise<void> {
      watched();
      borrowDebugger(page.debugger);
      if (hand.theirs && armed) return;
      hand.theirs = armed = true;
      await soon(Promise.all([chooser(page, true), inEveryFrame(page, HOLD_PRINT)]));
      watched();
    },
    /**
     * Hands the viewer's input to the page: what Electron reports meanwhile is not this computer's person. It reports a
     * key or a press as `send` puts it in (and answers only when the dialog that press opened is answered); a wheel it
     * reports once the page has it, so `reportedLate` waits for that.
     */
    inject<T>(send: () => Promise<T>, reportedLate = false): Promise<T> {
      watched();
      const done = () => { hand.injecting -= 1; };
      hand.injecting += 1;
      let sent: Promise<T>;
      try { sent = send(); } catch (error) { done(); throw error; }
      if (reportedLate) return sent.finally(done);
      done();
      return sent;
    },
    answer(id: string, choice: string | null): void {
      const waiting = hand.waiting;
      if (waiting?.id !== id) return;
      hand.waiting = null;
      waiting.answered(choice);
    },
    end(): void {
      ended = true;
      back();
      if (hands.get(page) === hand) hands.delete(page);
      if (page.isDestroyed()) return;
      page.removeListener('input-event', pressedHere).removeListener('before-mouse-event', pressedHere)
        .removeListener('console-message', consoleSaid).removeListener('did-frame-finish-load', loaded);
      page.debugger.removeListener('message', debuggerSaid).removeListener('detach', detached);
      endDebuggerBorrow(page.debugger);
    },
  };
}
