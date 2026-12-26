import { reachableFrom, type ModuleGraphContext } from './renderer-chunking.mjs'

/**
 * @@@launch-files - Left to itself, rolldown writes one file per set of entries that share a module: with the server and
 * every worker as entries, the app read 566 files to open. Windows examines each file the first time it is read.
 *
 * Code only the app uses is written as one file per moment it loads. Code an entry of its own (server, worker) also uses
 * keeps the split per entry, so none of those reads more than it needs. Code such an entry loads with import() counts too: the
 * server loads parts of itself before it knows the account's folder, and one of them in main.ts's file would start the app there.
 *
 * ❌ Do not put the two moments in one file: a chunk runs all its modules when it loads, and the session code reads
 * GUGU_HOME at its top level, which main.ts sets first (verify-main-static-graph.mts checks the result).
 */
const MOMENTS = [
  { name: 'main-app', root: 'electron/main.ts' },
  { name: 'session-app', root: 'electron/sessionpage/emdash-main-bridge.ts' },
] as const
const APP_ENTRIES = ['electron/window-entry.ts', ...MOMENTS.map(({ root }) => root)]

const isOneOf = (id: string, files: readonly string[]) => {
  const path = id.replaceAll('\\', '/')
  return files.some((file) => path.endsWith(`apps/desktop/${file}`))
}

/** Which of the app's files a module belongs in: `shared` when another entry reaches it too, undefined when not the app's. */
export function launchChunks(ctx: ModuleGraphContext): (id: string) => string | undefined {
  const ids = [...ctx.getModuleIds()]
  const others = reachableFrom(ctx, ids.filter((id) => ctx.getModuleInfo(id)?.isEntry && !isOneOf(id, APP_ENTRIES)), (_, id) => {
    const info = ctx.getModuleInfo(id)
    return [...info?.importedIds ?? [], ...info?.dynamicallyImportedIds ?? []].filter((next) => !isOneOf(next, APP_ENTRIES))
  })
  const moments = MOMENTS.map(({ name, root }) => ({ name, reached: reachableFrom(ctx, ids.filter((id) => isOneOf(id, [root]))) }))
  return (id) => {
    const first = moments.find(({ reached }) => reached.has(id))
    return first && (others.has(id) ? 'shared' : first.name)
  }
}

/** The rolldown output option, and the plugin that works out the chunks once the module graph is complete. */
export function launchCodeSplitting() {
  let chunkOf: (id: string) => string | undefined = () => undefined
  const test = (name: string) => (id: string) => chunkOf(id) === name
  return {
    plugin: {
      name: 'gugu-launch-chunks',
      buildEnd(this: unknown) {
        chunkOf = launchChunks(this as ModuleGraphContext)
      },
    },
    codeSplitting: {
      groups: [
        { name: 'shared', priority: 3, entriesAware: true, entriesAwareMergeThreshold: 0, test: test('shared') },
        ...MOMENTS.map(({ name }, index) => ({ name, priority: 2 - index, test: test(name) })),
      ],
    },
  }
}
