import { app, session, type Session } from 'electron'

/**
 * @@@page-storage-on-quit - what pages keep, written before the app exits.
 *
 * Each web page profile and each App has storage of its own beside the window's. Chromium writes cookies about every 30
 * seconds, and quitting ends in `process.reallyExit` (runtime-quit.ts), which waits for none of it: signing in to a site and
 * quitting soon after could come back signed out.
 */
const opened = new Set<Session>()

// Listening from load on: every storage is announced once, when it is first used.
app.on('session-created', (created) => { if (created.isPersistent()) opened.add(created) })

/** Every storage is asked, also when another one fails; the first failure is then thrown. */
export async function writePageStorage(): Promise<void> {
  const written = await Promise.allSettled([...opened.add(session.defaultSession)].map(async (each) => {
    each.flushStorageData()
    await each.cookies.flushStore()
  }))
  const failed = written.find((each) => each.status === 'rejected')
  if (failed) throw failed.reason
}
