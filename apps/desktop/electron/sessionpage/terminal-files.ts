import { rm, rmdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { registerSessionpageSessionRuntime } from './sessionpage-session-runtime-registry'

const owned = new Map<string, Set<string>>()

async function release(sessionId: string): Promise<void> {
  const files = owned.get(sessionId)
  if (!files) return
  owned.delete(sessionId)
  await Promise.all([...files].map(file => rm(file, { force: true })))
  // Never recursively remove a directory, even inside the private run root.
  for (const dir of new Set([...files].map(dirname))) {
    await rmdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error
    })
  }
}
registerSessionpageSessionRuntime({ name: 'terminal-files', teardown: release })

export async function releaseStoppedTerminalFiles(live: ReadonlySet<string> | null): Promise<void> {
  if (live) await Promise.all([...owned.keys()].filter(id => !live.has(id)).map(release))
}

export async function trackTerminalFiles(
  { sessionId, start }: { sessionId: string; start: 'fresh' | 'reattach' },
  write: (terminal: { start: 'fresh' | 'reattach'; files: Set<string> }) => Promise<void>,
): Promise<void> {
  const files = owned.get(sessionId) ?? new Set<string>()
  let ready = false
  try {
    await write({ start, files })
    ready = true
  } finally {
    // No PTY callback on a failed launch. A failed attach never owns the surviving engine's lifetime.
    if (files.size) owned.set(sessionId, files)
    if (!ready && start === 'fresh') await release(sessionId)
  }
}
