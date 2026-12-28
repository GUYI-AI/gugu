import { afterAll, vi } from 'vitest'
import { populateGlobal } from 'vitest/environments'
import { cancelPendingFromEarlierFiles } from './cancelPendingFromEarlierFiles'

// @@@file-start-reset — test files share a worker (@@@shared-worker in vitest.config.ts) and start here from the state a
// new worker gave them. Packages under node_modules stay loaded; re-importing them for every file was most of a run's time.
// Everything else a file can leave on the worker's long-lived objects is taken back below.
type WorkerStart = {
  env: NodeJS.ProcessEnv
  envValues: Record<string, string | undefined>
  process: [string, PropertyDescriptor | undefined][]
  /** Taken once the first file's setup files ran (file-start-globals.ts): packages they load install globals only once. */
  globals?: PropertyDescriptorMap
  /** Undoes what the file before left behind: the timers it scheduled, the listeners its modules added. */
  pending: Set<() => void>
  /** The `gugu` keys (@@@gugu-globals) on globalThis and process before any repo code ran: the config's, kept. */
  gugu?: Map<object, Map<PropertyKey, PropertyDescriptor>>
}
const start = (globalThis as { __guguWorkerStart?: WorkerStart }).__guguWorkerStart ??= {
  env: process.env,
  envValues: { ...process.env },
  process: (['platform', 'arch', 'stdin'] as const).map(name => [name, Object.getOwnPropertyDescriptor(process, name)]),
  pending: new Set(),
}
const tracked = Symbol.for('gugu.file-start-reset.tracked')

// Timers the files before left pending would fire in this file (a dying worker took them along), and the listeners their
// modules put on window or document would hear this file's events (both recorded at the end of this file).
cancelPendingFromEarlierFiles()

// Undo what vitest recorded first: its unstubs write back the values they saw, which the restores below then correct.
vi.unstubAllGlobals()
vi.unstubAllEnvs()

// The environment, in the worker's own process.env object: vi.stubEnv writes through a view of that object, and a file
// that assigned `process.env = {...}` (serverUpdaterResolvesAtSwitch.test.ts) left the next one reading another.
process.env = start.env
for (const key of Object.keys(process.env)) if (!(key in start.envValues)) delete process.env[key]
Object.assign(process.env, start.envValues)

// The platform: files redefine process.platform / arch / stdin to stand in for another OS, and not every one puts them back.
for (const [name, descriptor] of start.process) {
  if (descriptor) Object.defineProperty(process, name, descriptor)
  else delete (process as unknown as Record<string, unknown>)[name]
}

// Globals the worker started with come back if a file replaced them: a spy taken on setTimeout while fake timers were on
// restores the fake one after them (scrollbarAutoHide7641.test.ts).
//   ❌ Nothing here removes a global a file added: a package loaded once per worker adds those too (a validator's global
//   registry), and the next file cannot tell the two apart. A file cleans up what it adds — vi.stubGlobal, or remove it
//   in afterEach/afterAll. Listeners on window and document are told apart by who added them (see the end of this file).
//   ❌ Nor does anything here put back vitest's own `__vitest_*` globals: vitest installs a new worker state for every file
//   (its file path, which keys the file's mock registry, and its RPC). Putting back the first file's ran every later file of
//   the worker under the first file's state.
vi.useRealTimers()
const globals = start.globals
if (globals) {
  for (const key of Reflect.ownKeys(globals)) {
    if (typeof key === 'string' && key.startsWith('__vitest_')) continue
    const before = globals[key as string], now = Object.getOwnPropertyDescriptor(globalThis, key)
    if (now?.value !== before.value || now?.get !== before.get || now?.set !== before.set) Reflect.defineProperty(globalThis, key, before)
  }
}

// @@@gugu-globals - Repo modules keep some state on globalThis or process, under `Symbol.for('gugu.…')` or `__GUGU_…__`, so
// that the app's two bundles share one copy (the bell, persistent notices, …). The modules are evaluated anew per file;
// what they put there is not, and a file read what the file before left (a delivery failure in the bell, gugu-dev#2939).
// Removed by prefix, after the restore above (which would put the first file's back), so a key added later is covered.
// What was there before any repo code ran (vitest.config.ts `define`: __GUGU_TARGET__, __GUGU_MARKET_URL__) is the
// config's, and is put back as it was. The setup files' own markers sit on functions (fetch, the schedulers) and stay.
const isGugu = (key: PropertyKey) => typeof key === 'symbol'
  ? Symbol.for(key.description ?? '') === key && (key.description ?? '').startsWith('gugu.')
  : typeof key === 'string' && key.startsWith('__GUGU_')
const hosts = [globalThis, process] as object[]
const configured = start.gugu ??= new Map(hosts.map(host => [host, new Map(Reflect.ownKeys(host).filter(isGugu)
  .map(key => [key, Object.getOwnPropertyDescriptor(host, key)!]))]))
for (const host of hosts) {
  const kept = configured.get(host)!
  for (const key of Reflect.ownKeys(host)) if (isGugu(key) && !kept.has(key)) Reflect.deleteProperty(host, key)
  for (const [key, descriptor] of kept) Reflect.defineProperty(host, key, descriptor)
}

// The jsdom window (the global itself in a jsdom worker) stays: libraries loaded once hold its objects. vitest's jsdom
// environment puts its properties on the global as accessors that keep what a file assigns to them (`window.focus = …`)
// to themselves, out of reach of the restore above; populateGlobal over the same window makes them anew. Accessors it
// made share the factory of `document`'s. The document gets a new root, and the stores that outlive it are emptied: an
// interface language one file saved there drew the next file's pages in that language.
const jsdom = (globalThis as { jsdom?: { window: Window } }).jsdom
if (globals && jsdom) {
  const accessor = (key: string) => Object.getOwnPropertyDescriptor(globalThis, key)?.get?.toString()
  const windowAccessor = accessor('document')
  const additionalKeys = Object.getOwnPropertyNames(globalThis).filter(key => accessor(key) === windowAccessor)
  populateGlobal(globalThis, jsdom.window, { bindFunctions: true, additionalKeys })
  // Made anew above: the next file starts from these.
  start.globals = Object.getOwnPropertyDescriptors(globalThis)
  const root = document.createElement('html')
  root.append(document.createElement('head'), document.createElement('body'))
  document.documentElement.replaceWith(root)
  jsdom.window.localStorage.clear()
  jsdom.window.sessionStorage.clear()
}

// What repo code leaves behind is undone by the next file; what code under node_modules leaves behind stays. That is the
// line vi.resetModules() below draws: repo modules are evaluated anew per file, packages under node_modules once per
// worker, and a package keeps its own state across files. React's scheduler is one: it captured setImmediate when it
// loaded, and while a render is in flight it keeps exactly one setImmediate pending and schedules no other. Cancelling that
// one left it waiting forever, and every React update outside act() in the rest of the worker never rendered.
// The caller is the first frame above the recorder that is not vitest's spy: a call made while a file spies on
// window.addEventListener (or setTimeout) passes through the spy, and judging the spy's own frame filed the repo listeners
// as a package's (appBridgeGestureB4 spied while importing a preload, and its keydown listener fired in later files).
//   ❌ A file that puts its own function in place of a scheduler and calls the real one from it is that first frame for
//   every call while it stands, a package's included: jsdom's animation-frame timer was cancelled as that file's, with a
//   package's frame callback still waiting, and no frame ran again in the worker (Q-0167). Watch a scheduler with
//   vi.spyOn, which passes through.
const fromNodeModules = () => new Error().stack!.split('\n').slice(3)
  .find(frame => !frame.includes('/node_modules/@vitest/spy/'))?.includes('/node_modules/')

// Record what this file schedules, for the next file to cancel.
const schedulers = [['setTimeout', 'clearTimeout'], ['setInterval', 'clearInterval'], ['setImmediate', 'clearImmediate'],
  ['requestAnimationFrame', 'cancelAnimationFrame'], ['requestIdleCallback', 'cancelIdleCallback']] as const
const scope = globalThis as unknown as Record<string, ((...args: unknown[]) => unknown) & { [tracked]?: true }>
for (const [name, cancelName] of schedulers) {
  const schedule = scope[name], cancel = scope[cancelName]
  if (typeof schedule !== 'function' || schedule[tracked]) continue
  const recording = function (this: unknown, ...args: unknown[]) {
    const handle = schedule.apply(this, args)
    if (!fromNodeModules()) start.pending.add(() => cancel.call(globalThis, handle))
    return handle
  }
  // Keeps what hangs off the original, util.promisify.custom included.
  for (const key of Object.getOwnPropertySymbols(schedule)) Object.defineProperty(recording, key, Object.getOwnPropertyDescriptor(schedule, key)!)
  scope[name] = Object.assign(recording, { [tracked]: true as const })
}

// Record the listeners repo code puts on window and document, for the next file to remove. vi.resetModules() below drops
// the module instances that added them, but the window outlives them: a module that listens from its top level
// (a window's `online`) would keep one listener per file that loaded it, each calling into that file's mocks. What
// code under node_modules adds stays (Solid's click delegation on document). The window's functions are made anew per file
// (populateGlobal above), so wrap them every time.
if (jsdom) {
  for (const target of [globalThis as unknown as EventTarget, document]) {
    const add = target.addEventListener as EventTarget['addEventListener'] & { [tracked]?: true }, remove = target.removeEventListener
    if (add[tracked]) continue
    target.addEventListener = Object.assign((...args: Parameters<EventTarget['addEventListener']>) => {
      if (args[1] && !fromNodeModules()) start.pending.add(() => remove.call(target, args[0], args[1], args[2]))
      add.apply(target, args)
    }, { [tracked]: true as const })
  }
}

// react-query hears the window's online and offline, and lives as long as the worker: left offline by one file, it held
// every read of the files after it. Put back by the file that did it, so that what waited is sent to its own mocks.
if (jsdom) {
  const { onlineManager } = await import('@tanstack/react-query')
  afterAll(() => { onlineManager.setOnline(true) })
}

// sonner keeps its toasts for the worker, and a Toaster mounted later is handed every toast not yet dismissed: the toasts one
// file raised showed in the next file's notice host (aboutUpdateDownloading drew another file's queued-edit failure).
// Dismissed by the file that raised them.
const { toast } = await import('sonner')
afterAll(() => { toast.dismiss() })

// A module a file's code is still loading when it ends would arrive in the next file, bound to the real modules that file
// mocks (app-draft-attach asked the real backend for a client loaded this way). Waited for by the file that started it.
afterAll(() => vi.dynamicImportSettled())

// The file's own module instances and mocks.
vi.resetModules()
;(globalThis as { __vitest_mocker__?: { reset(): void } }).__vitest_mocker__?.reset()
