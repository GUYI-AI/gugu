// @vitest-environment jsdom
// L4 10-02 (主人「第三项也带上吧」): an App card says which machine it installs on — this computer by default, or another
// machine this window is linked to, from the same list as a new task and the Library (deviceScopeTrayDevices over
// remoteHostsStore). That machine fetches and checks the card's package itself (installAttachment there). D-31 (owner 10-06
// 「怎么符合用户思维和操作路径怎么来」): the person is asked here, where they clicked — that machine hands back what it would
// ask, and installs only the bytes they agreed to, given where they ticked. Control (dev 9c3b90bab5): the card has no choice.
import { act, createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const manifest = {
  id: 'reader',
  name: 'Reader',
  version: '1.0.0',
  apiVersion: 3,
  defaultLocale: 'en',
  entry: 'main.html',
  permissions: {},
  contributes: { tabs: [{ name: 'main', title: 'Read' }] },
}
const localInstall = vi.fn(async () => ({ success: true, data: { installed: true, outcome: 'confirmed', version: '1.0.0' } }))
const remoteInstalls: { machine: string | null; args: Record<string, unknown> }[] = []
/** What the other machine answers to an install (`consent: return` first): installed, or what it would ask. */
let thereAnswers = (_args: Record<string, unknown>, _machine?: string | null): Record<string, unknown> => ({ installed: true, outcome: 'confirmed' })
/** The machines this window is linked to (remoteHostsStore), as the store keeps them. */
const hosts = new Map<string, { device: Record<string, unknown> }>()
const host = (id: string, label: string, patch: Record<string, unknown> = {}) =>
  hosts.set(id, { device: { id, label, isOnline: true, platform: 'darwin', lastSeenAt: null, sessionDigest: null, directTerminal: false, hostKind: 'desktop', ...patch } })
const sheets: unknown[][] = []
let sheetAnswer: { outcome: string; alsoOn?: string[] } = { outcome: 'confirmed' }
/** What the install would be allowed, one line each (describePermissions); one line unless a test says more. */
let permissionLines: string[] | null = null

vi.mock('../../../../apps/desktop/src/components/appSlot/appsHere', () => ({
  appsHere: { runs: () => true, grantable: (value: unknown) => value, installAttachment: localInstall },
}))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', () => ({
  rpcOn: (machine: string | null) => ({
    extensions: {
      installAttachment: async (args: Record<string, unknown>) => {
        remoteInstalls.push({ machine, args })
        const data = thereAnswers(args, machine)
        // `failWith`: that machine's install failed (not a refusal) — the network, say.
        return typeof data.failWith === 'string' ? { success: false, error: data.failWith } : { success: true, data }
      },
    },
  }),
}))
vi.mock('../../../../apps/desktop/src/session/renderer/features/extensions/install-consent', () => ({
  installConsentPrompt: () => ({ title: 'Install Reader?', description: 'No permissions', confirmLabel: 'Install' }),
  askInShell: (...args: unknown[]) => {
    sheets.push(args)
    return Promise.resolve(sheetAnswer)
  },
}))
vi.mock('../../../../apps/desktop/src/session/renderer/features/remote-hosts/remote-hosts-store', () => ({
  remoteHostsStore: {
    hosts,
    device: (id: string) => hosts.get(id)?.device ?? null,
    connectionState: () => 'open',
    start: () => undefined,
    wakeCloudComputer: async () => undefined,
  },
}))
// The card picks with the product's MachinePicker. Its menu does not pop up in jsdom, so it is drawn in place (as in
// machine-picker.test.ts): what the menu lists, what is greyed and why, and what a click picks.
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => children,
  DropdownMenuSeparator: () => null,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => createElement('div', { 'data-testid': 'menu' }, children),
  DropdownMenuItem: ({ children, disabled, onClick, ...props }: { children: ReactNode; disabled?: boolean; onClick?: () => void }) =>
    createElement('button', { type: 'button', role: 'menuitem', ...props, disabled, onClick: disabled ? undefined : onClick }, children),
  DropdownMenuTrigger: ({ render }: { render?: ReactNode }) => render ?? null,
}))
vi.mock('../../../../apps/desktop/src/components/extensionBundle/sharedPackages', () => ({
  readPackageSummary: async () => ({ ok: true, manifest: manifest }),
  packageKey: (card: { source: { kind: string; url?: string }; messageId: string }) => (card.source.kind === 'url' ? `url:${card.source.url}` : `msg:${card.messageId}`),
  installPackageOf: (card: { messageId: string }) => ({ messageId: card.messageId }),
  chatPackageCards: async () => [],
  newestSharedPackages: <P,>(packages: P[]) => packages,
}))
// Read: nothing installed here.
vi.mock('../../../../apps/desktop/src/session/renderer/features/extensions/installed-extensions', () => ({
  installedApps: { refresh: async () => undefined },
  useInstalledApps: () => ({ state: 'value', stale: false, error: null, value: { manifests: [], origins: {}, manifestFor: () => undefined } }),
}))
vi.mock('../../../../apps/desktop/src/session/renderer/features/extensions/extension-consent', () => ({
  // Says which computer it was asked about (`machine`), so the card's preview can be read for it.
  describePermissions: (_manifest: unknown, _t: unknown, machine?: string) => permissionLines?.join('\n') ?? (machine ? `No permissions, on ${machine}` : 'No permissions'),
}))
// The language case marks each word with the language it was asked in: a redraw after a switch shows the new one.
const language = vi.hoisted(() => ({ marked: false }))
vi.mock('../../../../apps/desktop/src/session/renderer/localization/locale-store', async () => {
  const { getLocaleSnapshot } = await import('../../../../apps/desktop/src/i18n/runtime')
  return {
    translateSessionMessage: (key: string, params?: Record<string, string>) =>
      `${language.marked ? `${getLocaleSnapshot().resolvedLocale}:` : ''}${params ? `${key}:${Object.values(params).join('|')}` : key}`,
  }
})

const { AppBundleCard: ExtensionBundleCard } = await import('../../../../apps/desktop/src/components/extensionBundle/ExtensionBundleCard')
const { createReactHarness } = await import('../../../support/testHarness')
const { followRendererSession } = await import('../../../../apps/desktop/src/lib/replica')
// The package summary is the account's replica: a signed-in account reads it.
followRendererSession('SIGNED_IN', 'me')

const URL_ = 'https://db.example/storage/v1/object/public/chat-media/u1/reader-1.0.0.guguext'
const ASK = { sourceDir: '/there/x', manifest, manifestDigest: 'digest-r', revokedPermissions: [], given: { first: true } }
const harnesses: ReturnType<typeof createReactHarness>[] = []
afterEach(() => {
  harnesses.splice(0).forEach((harness) => harness.cleanup())
  localInstall.mockClear()
  remoteInstalls.length = 0
  sheets.length = 0
  hosts.clear()
  thereAnswers = () => ({ installed: true, outcome: 'confirmed' })
  sheetAnswer = { outcome: 'confirmed' }
  permissionLines = null
})

const OLD_CARD = { source: { kind: 'url' as const, url: URL_ }, messageId: 'm-old' }
async function card(pkg: { source: unknown; messageId: string } = OLD_CARD) {
  const harness = createReactHarness()
  harnesses.push(harness)
  await harness.render(createElement(ExtensionBundleCard, { meta: { sizeBytes: 1024, fileName: 'reader-1.0.0.guguext' }, card: pkg as never, isMine: false, chatId: 'g1' }))
  // The summary arrives a tick later (the package's replica read, then react-query's notify).
  await act(async () => { await vi.waitFor(() => expect(harness.container.querySelector('[data-testid="extension-bundle-card-reading"]')).toBeNull()) })
  const q = (selector: string) => harness.container.querySelector<HTMLElement>(selector)
  const pick = async (id: string) => {
    await act(async () => q(`[data-testid="menu"] [data-device-id="${id}"]`)!.click())
  }
  return { q, pick, install: () => q('[data-testid="extension-bundle-card-install"]')! }
}

describe('an App card installs on the machine the person picks', () => {

  // 复核 10-15: the card's preview is what the consent will say where it installs — the machine picked, named.
  it('the permission preview follows the machine picked: this device, then the other one by name', async () => {
    host('dev-b', 'mac1 B')
    const { q, pick } = await card()
    expect(q('[data-testid="extension-bundle-card-permissions"]')?.textContent).toBe('No permissions')
    await pick('dev-b')
    expect(q('[data-testid="extension-bundle-card-permissions"]')?.textContent).toBe('No permissions, on mac1 B')
  })

  // owner 11-07「点了之后还只能选择本机，其它都是灰掉的」: a Gugu server installs Apps (since 10-15) and an awake cloud computer
  // is one — both choosable, as in the install sheet; only a machine that cannot take it is greyed, and it says why.
  it("the product's machine picker: this computer first, servers and cloud computers choosable, an offline one greyed with why", async () => {
    host('dev-b', 'mac1 B')
    host('off', 'old laptop', { isOnline: false })
    host('srv', 'gpu server', { hostKind: 'server', platform: 'linux' })
    host('cloud', 'cloud box', { hostKind: 'server', cloudComputer: 'awake' })
    const { q } = await card()
    expect(q('[data-testid="extension-bundle-card-machine"]')?.dataset.selectedId).toBe('local')
    const rows = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="menu"] [data-device-id]')]
    expect(rows.map((row) => [row.dataset.deviceId, row.disabled])).toEqual([
      ['local', false],
      ['cloud', false],
      ['srv', false],
      ['dev-b', false],
      ['off', true],
    ])
    expect(rows.at(-1)?.textContent).toContain('machinePicker.offline')
  })

  it('a Gugu server picked: Install goes to it, named', async () => {
    host('srv', 'gpu server', { hostKind: 'server', platform: 'linux' })
    const { q, pick, install } = await card()
    await pick('srv')
    expect(install().hasAttribute('disabled')).toBe(false)
    await act(async () => install().click())
    expect(remoteInstalls.map(({ machine }) => machine)).toEqual(['srv'])
    expect(q('[data-testid="extension-bundle-card-there"]')?.textContent).toBe('extensions.bundleCardInstalledOn:gpu server')
  })

  it('a cloud computer still asleep, picked: woken, and Install waits until it is awake (the sheet reads the same answer)', async () => {
    host('cloud', 'cloud box', { hostKind: 'server', cloudComputer: 'asleep' })
    const { pick, install } = await card()
    await pick('cloud')
    expect(install().hasAttribute('disabled')).toBe(true)
  })

  it("another machine asking nothing: it installs the card's package, and the card says it is there", async () => {
    host('dev-b', 'mac1 B')
    const { q, pick, install } = await card()
    await pick('dev-b')
    await act(async () => install().click())
    expect(remoteInstalls).toEqual([{ machine: 'dev-b', args: { messageId: 'm-old', chatId: 'g1', consent: { kind: 'return' } } }])
    expect(sheets).toEqual([])
    expect(localInstall).not.toHaveBeenCalled()
    expect(q('[data-testid="extension-bundle-card-there"]')?.textContent).toBe('extensions.bundleCardInstalledOn:mac1 B')
  })

  it('#7290 a card in the group folder, too: that machine is asked by the message (it reads it as the same person), never a URL', async () => {
    host('dev-b', 'mac1 B')
    const { pick, install } = await card({ source: { kind: 'item', itemId: 'i1', version: 1 }, messageId: 'm-new' })
    await pick('dev-b')
    await act(async () => install().click())
    expect(remoteInstalls).toEqual([{ machine: 'dev-b', args: { messageId: 'm-new', chatId: 'g1', consent: { kind: 'return' } } }])
  })

  it('another machine that asks: the person is asked here (naming it), and it installs only the bytes agreed to', async () => {
    host('dev-b', 'mac1 B')
    thereAnswers = (args) => ((args.consent as { kind: string }).kind === 'return'
      ? { installed: false, outcome: 'ask', id: 'reader', ask: ASK }
      : { installed: true, outcome: 'confirmed', id: 'reader' })
    const { q, pick, install } = await card()
    await pick('dev-b')
    await act(async () => install().click())
    expect(sheets).toHaveLength(1)
    // What it gives there is that machine's own answer, and the machine is named on the sheet.
    expect(sheets[0]?.[3]).toEqual(ASK.given)
    expect(sheets[0]?.[5]).toBe('mac1 B')
    expect(remoteInstalls.map(({ args }) => args.consent)).toEqual([{ kind: 'return' }, { kind: 'given', digest: 'digest-r' }])
    expect(q('[data-testid="extension-bundle-card-there"]')?.textContent).toBe('extensions.bundleCardInstalledOn:mac1 B')
  })

  it('the person says no here: nothing is installed there', async () => {
    host('dev-b', 'mac1 B')
    thereAnswers = () => ({ installed: false, outcome: 'ask', id: 'reader', ask: ASK })
    sheetAnswer = { outcome: 'declined' }
    const { q, pick, install } = await card()
    await pick('dev-b')
    await act(async () => install().click())
    expect(remoteInstalls).toHaveLength(1)
    expect(q('[data-testid="extension-bundle-card-there"]')).toBeNull()
  })

  // owner 10-16「装的时候一次选好装到哪几台」: with another machine linked, this computer's install is asked in this window
  // too, so the one sheet can list the others; ticked, the same yes installs there — only the package agreed to.
  it('this computer, with another one linked: asked here, listing it; ticked, the same yes installs it there too', async () => {
    host('dev-b', 'mac1 B')
    host('off', 'old laptop', { isOnline: false })
    thereAnswers = (args) => ((args.consent as { kind: string }).kind === 'return'
      ? { installed: false, outcome: 'ask', id: 'reader', ask: ASK }
      : { installed: true, outcome: 'confirmed', id: 'reader', version: '1.0.0' })
    sheetAnswer = { outcome: 'confirmed', alsoOn: ['dev-b'] }
    const { q, install } = await card()
    await act(async () => install().click())
    expect(localInstall).not.toHaveBeenCalled()
    // The sheet lists the other machines by name, the offline one too (it greys it, as the machine picker does); this one is
    // not named (it is this computer).
    expect(sheets[0]?.[5]).toBeUndefined()
    expect(sheets[0]?.[6]).toEqual([{ id: 'dev-b', label: 'mac1 B' }, { id: 'off', label: 'old laptop' }])
    expect(remoteInstalls.map(({ machine, args }) => [machine, args.consent])).toEqual([
      [null, { kind: 'return' }],
      [null, { kind: 'given', digest: 'digest-r' }],
      ['dev-b', { kind: 'return' }],
      ['dev-b', { kind: 'given', digest: 'digest-r' }],
    ])
    // Architecture I3: the computer ticked as well installs there — not for this chat — so it adds no row of this chat's
    // that the sheet never named; the computer the sheet was for installs for the chat, as the card asked.
    expect(remoteInstalls.filter(({ machine }) => machine === 'dev-b').every(({ args }) => !('chatId' in args))).toBe(true)
    expect(remoteInstalls.filter(({ machine }) => machine === null).every(({ args }) => args.chatId === 'g1')).toBe(true)
    expect(q('[data-testid="extension-bundle-card-there"]')?.textContent).toBe('extensions.bundleCardInstalledOn:mac1 B')
  })

  it('a machine ticked that fetched another package installs nothing there, and says so', async () => {
    host('dev-b', 'mac1 B')
    thereAnswers = (args, machine) => ((args.consent as { kind: string }).kind === 'return'
      ? { installed: false, outcome: 'ask', id: 'reader', ask: machine === 'dev-b' ? { ...ASK, manifestDigest: 'digest-other' } : ASK }
      : { installed: true, outcome: 'confirmed', id: 'reader' })
    sheetAnswer = { outcome: 'confirmed', alsoOn: ['dev-b'] }
    const { q, install } = await card()
    await act(async () => install().click())
    expect(remoteInstalls.filter(({ machine }) => machine === 'dev-b').map(({ args }) => args.consent)).toEqual([{ kind: 'return' }])
    expect(q('[data-testid="extension-bundle-card-there"]')?.textContent).toBe('extensions.bundleCardNotInstalledOn:mac1 B')
  })

  it('no other machine linked (a phone, or only this computer): no choice is drawn', async () => {
    const { q } = await card()
    expect(q('[data-testid="extension-bundle-card-machine"]')).toBeNull()
  })
})

// 复核 #7300 要改 4: two other computers ticked in the one sheet — the first fetched another package (not installed there),
// the second installed it. Each says what it came to, by name: one that did not install is never hidden behind the other.
// owner 11-07「卡片很怪(瘦长)」: several permissions fold into one row — the count and the first — and open to all of them.
describe("an App card's permissions", () => {
  it('fold to the count and the first line, and open to the whole list', async () => {
    permissionLines = ['Read the files', 'Change the files', 'See the agents']
    const { q } = await card()
    const fold = q('[data-testid="extension-bundle-card-permissions"]') as HTMLDetailsElement
    const summary = () => q('[data-testid="extension-bundle-card-permissions-toggle"]')!.textContent
    expect(fold.open).toBe(false)
    expect(summary()).toBe('extensions.bundleCardPermissions:3: Read the filesextensions.expand')
    await act(async () => q('[data-testid="extension-bundle-card-permissions-toggle"]')!.click())
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(fold.open).toBe(true)
    expect(summary()).toBe('extensions.bundleCardPermissions:3extensions.collapse')
    expect([...fold.querySelectorAll('li')].map((item) => item.textContent)).toEqual(permissionLines)
  })
})

describe('two other computers ticked on a card', () => {
  it('each says what it came to — the one that did not install, too', async () => {
    host('dev-b', 'mac1 B')
    host('dev-c', 'mac1 C')
    thereAnswers = (args, machine) => ((args.consent as { kind: string }).kind === 'return'
      ? { installed: false, outcome: 'ask', id: 'reader', ask: machine === 'dev-b' ? { ...ASK, manifestDigest: 'digest-other' } : ASK }
      : { installed: true, outcome: 'confirmed', id: 'reader', version: '1.0.0' })
    sheetAnswer = { outcome: 'confirmed', alsoOn: ['dev-b', 'dev-c'] }
    const { install } = await card()
    await act(async () => install().click())
    const calls = remoteInstalls.map(({ machine, args }) => `${machine}:${(args.consent as { kind: string }).kind}`)
    expect(calls).toEqual(['null:return', 'null:given', 'dev-b:return', 'dev-c:return', 'dev-c:given'])
    const there = [...document.querySelectorAll('[data-testid="extension-bundle-card-there"]')].map((element) => element.textContent)
    expect(there).toEqual(['extensions.bundleCardNotInstalledOn:mac1 B', 'extensions.bundleCardInstalledOn:mac1 C'])
  })
})

// 复核 cf03d66d35: E-05 can refuse at the second step too — that computer got the market's copy of the App while the person
// read the sheet. The card reads both answers with `answered` (as installAgreedOn does): a refusal at either step is said,
// with what is there, never counted as installed; the other computers ticked under the same yes each say what they came to.
describe('a refusal after the yes (E-05 at the second step)', () => {
  const REFUSED = { installed: false, outcome: 'refused', id: 'reader', name: 'Reader', version: '1.0.0', reason: 'a package from chat cannot replace it', from: 'market', installedVersion: '0.9.0' }
  const askThenRefuse = (refuseOn: (machine: string | null | undefined) => boolean) => (args: Record<string, unknown>, machine?: string | null) =>
    (args.consent as { kind: string }).kind === 'return'
      ? { installed: false, outcome: 'ask', id: 'reader', ask: ASK }
      : refuseOn(machine) ? REFUSED : { installed: true, outcome: 'confirmed', id: 'reader', version: '1.0.0' }

  it('the machine picked refuses with the yes: the card says what is there, not that it installed', async () => {
    host('dev-b', 'mac1 B')
    thereAnswers = askThenRefuse((machine) => machine === 'dev-b')
    const { q, pick, install } = await card()
    await pick('dev-b')
    await act(async () => install().click())
    expect(remoteInstalls.map(({ args }) => (args.consent as { kind: string }).kind)).toEqual(['return', 'given'])
    const said = q('[data-testid="extension-bundle-card-there"]')
    expect(said?.dataset.installed).toBe('false')
    expect(said?.textContent).toContain('extensions.installedHereMarket')
    expect(said?.textContent).toContain('mac1 B')
    expect(said?.textContent).toContain('extensions.chatCannotReplace')
  })

  it('this computer refuses with the yes: said here; the computer ticked with it still installs, and says so', async () => {
    host('dev-b', 'mac1 B')
    thereAnswers = askThenRefuse((machine) => machine === null)
    sheetAnswer = { outcome: 'confirmed', alsoOn: ['dev-b'] }
    const { q, install } = await card()
    await act(async () => install().click())
    expect(q('[data-testid="extension-bundle-card-refused"]')?.textContent).toContain('extensions.chatCannotReplace')
    expect(remoteInstalls.map(({ machine, args }) => `${machine}:${(args.consent as { kind: string }).kind}`)).toEqual(['null:return', 'null:given', 'dev-b:return', 'dev-b:given'])
    expect(q('[data-testid="extension-bundle-card-there"]')?.textContent).toBe('extensions.bundleCardInstalledOn:mac1 B')
  })

  // 复核 acd3015dad (X4): the machine picked refuses at once — before any sheet — with what is there; nothing is asked.
  it('the machine picked refuses at the first step: said with what is there, one call, no sheet', async () => {
    host('dev-b', 'mac1 B')
    thereAnswers = () => REFUSED
    const { q, pick, install } = await card()
    await pick('dev-b')
    await act(async () => install().click())
    expect(remoteInstalls).toHaveLength(1)
    expect(sheets).toEqual([])
    const said = q('[data-testid="extension-bundle-card-there"]')
    expect(said?.dataset.installed).toBe('false')
    expect(said?.textContent).toContain('extensions.chatCannotReplace')
  })

  it('this device alone (no other machine): its one-step install refused is said with what is there', async () => {
    localInstall.mockResolvedValueOnce({ success: true, data: REFUSED } as never)
    const { q, install } = await card()
    await act(async () => install().click())
    expect(localInstall).toHaveBeenCalledTimes(1)
    expect(q('[data-testid="extension-bundle-card-refused"]')?.textContent).toContain('extensions.chatCannotReplace')
  })

  it('this computer fails with the yes for another reason (the network): the computer ticked still installs and says so', async () => {
    host('dev-b', 'mac1 B')
    // This computer's own second answer is a failure, not a refusal; the computer ticked installs.
    const installs = askThenRefuse(() => false)
    thereAnswers = (args, machine) => (machine === null && (args.consent as { kind: string }).kind === 'given' ? { failWith: 'network down' } : installs(args, machine))
    sheetAnswer = { outcome: 'confirmed', alsoOn: ['dev-b'] }
    const { q, install } = await card()
    await act(async () => install().click())
    expect(remoteInstalls.map(({ machine, args }) => `${machine}:${(args.consent as { kind: string }).kind}`)).toEqual(['null:return', 'null:given', 'dev-b:return', 'dev-b:given'])
    expect(q('[data-testid="extension-bundle-card-there"]')?.textContent).toBe('extensions.bundleCardInstalledOn:mac1 B')
    expect(harnesses.at(-1)!.container.textContent).toContain('extensions.bundleCardInstallFailed')
  })

  it('a computer ticked refuses with the yes: it says so, with what is there', async () => {
    host('dev-b', 'mac1 B')
    thereAnswers = askThenRefuse((machine) => machine === 'dev-b')
    sheetAnswer = { outcome: 'confirmed', alsoOn: ['dev-b'] }
    const { q, install } = await card()
    await act(async () => install().click())
    const said = q('[data-testid="extension-bundle-card-there"]')
    expect(said?.dataset.installed).toBe('false')
    expect(said?.textContent).toContain('extensions.chatCannotReplace')
  })
})

describe('an App card follows the app\'s language', () => {
  // The picker sits in an observer: the language is its input, so a switch (no reload) renames 「this computer」.
  it('the picker\'s own machine follows a language switch', async () => {
    const { getLocaleSnapshot, setLocalePreference } = await import('../../../../apps/desktop/src/i18n')
    const prior = getLocaleSnapshot().preference
    act(() => setLocalePreference('en-US'))
    language.marked = true
    try {
      host('dev-b', 'mac1 B')
      await card()
      const local = () => document.querySelector('[data-testid="menu"] [data-device-id="local"]')?.textContent
      const before = local()
      expect(before).toContain('en-US:session.deviceLocal')
      act(() => setLocalePreference('zh-CN'))
      await act(async () => { await vi.waitFor(() => expect(local()).not.toBe(before)) })
      expect(local()).toContain('zh-CN:session.deviceLocal')
    } finally {
      language.marked = false
      act(() => setLocalePreference(prior))
    }
  })
})
