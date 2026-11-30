import { rename, rm } from 'node:fs/promises';

/**
 * @@@wdfilter-rundown — a killed Windows process keeps its files until it has finished exiting, and closing a file it
 * wrote waits for Defender's scan-on-close (PspExitThread -> ObKillProcess -> IopCloseFile -> WdFilter!MpPreCleanup ->
 * FltSendMessage): 8-50 s on a test VM, after taskkill has returned (GUYI-AI/gugu-dev#1838). What the next attempt needs
 * is the abandoned attempt's install directory, so wait for that directory itself: it renames away and back. Only
 * "in use" errors keep the wait going. The installer waits for its executable the same way
 * (patches/app-builder-lib, WAIT_APP_EXE_RELEASED), with the same budget.
 */
export const RELEASE_WAIT_MS = 60_000;

export async function waitForDirectoryReleased(dir: string, budgetMs = RELEASE_WAIT_MS): Promise<void> {
  const probe = `${dir}.release-probe`;
  await rm(probe, { recursive: true, force: true });
  const deadline = Date.now() + budgetMs;
  for (;;) {
    try {
      await rename(dir, probe);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      if (code !== 'EBUSY' && code !== 'EPERM') return;
      if (Date.now() >= deadline) throw new Error(`${dir} is still in use ${budgetMs} ms after its install was stopped: ${code}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  await rename(probe, dir);
}
