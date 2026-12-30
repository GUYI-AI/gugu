import type { LeasablePage } from './page-protocol';

/**
 * @@@borrowed-debugger - A page takes one debugger. A viewer on another computer only needs one to hand a person's input
 * and questions through, so it borrows the attachment: a driver (the page protocol) takes it over, and the borrower uses
 * whoever's is there and attaches again once that one let go.
 */
type PageDebugger = LeasablePage['debugger'];
const borrowed = new WeakMap<PageDebugger, () => void>();

export const isDebuggerBorrowed = (debuggerApi: PageDebugger): boolean => borrowed.has(debuggerApi);

export function borrowDebugger(debuggerApi: PageDebugger): void {
  if (debuggerApi.isAttached()) return;
  debuggerApi.attach('1.3');
  const ended = () => { borrowed.delete(debuggerApi); debuggerApi.removeListener('detach', ended); };
  borrowed.set(debuggerApi, ended);
  debuggerApi.on('detach', ended);
}

/** Ends a borrowed attachment: given back by its borrower, or taken by a driver. A driver's own is left alone. */
export function endDebuggerBorrow(debuggerApi: PageDebugger): void {
  const ended = borrowed.get(debuggerApi);
  if (!ended) return;
  ended();
  if (debuggerApi.isAttached()) debuggerApi.detach();
}
