import { BrowserWindow } from 'electron';

// @@@keep-covered-windows-drawn - macOS tells a window wholly behind an opaque one that nobody sees it. Chrome then stops
// drawing, and every picture taken of it, for the agent and for the person, stays the old one. A window a little less than
// opaque does not count as covering, and 0.999 looks the same as 1. Each use holds it for 30 seconds more; nothing else
// ends it, so a stop, a crash or another account's agent needs no word of its own here.
let opaqueAgain: ReturnType<typeof setTimeout> | undefined;
// 0 is a pop-out on its way out (aux-window.ts): it stays clear.
const setWindowsOpacity = (opacity: number) => { for (const win of BrowserWindow.getAllWindows()) if (win.getOpacity() > 0) win.setOpacity(opacity); };
export function keepCoveredWindowsDrawn(): void {
  clearTimeout(opaqueAgain);
  setWindowsOpacity(0.999);
  opaqueAgain = setTimeout(setWindowsOpacity, 30_000, 1);
}
