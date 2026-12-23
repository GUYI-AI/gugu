// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

// @@@local-file-url: a `file:` link in any message names a path on the computer it is clicked on — whoever sent it, from
// whichever machine. It is shown in this computer's file manager (a folder opened), or said not to be here.
vi.mock('@/platform', async original => {
  const actual = await original<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, kind: 'electron' } }
})
const { openIn, notify, extensionsOpenLink } = vi.hoisted(() => ({ openIn: vi.fn(), notify: vi.fn(), extensionsOpenLink: vi.fn() }))
vi.mock('@renderer/lib/ipc', () => ({ rpc: { app: { openIn, openPath: vi.fn(), showItemInFolder: vi.fn() }, extensions: { openLink: extensionsOpenLink } } }))
vi.mock('@/lib/notices', () => ({ notify }))

// Loaded before the clicks: imports of a mocked module that overlap its first load are handed the real one.
await import('@renderer/lib/ipc')
const { followLink } = await import('../guguLinks')
const { followMessageLink } = await import('./followMessageLink')

afterEach(() => vi.clearAllMocks())

it('shows the path a file: link names on this computer, whoever sent the message', async () => {
  openIn.mockResolvedValue({ success: true })
  const message = { id: 'm1', chat_id: 'c1', sender_user_id: 'an-agent-on-another-machine' } as never
  expect(followMessageLink('file:///Users/Shared/', { message })).toBe(true)
  expect(followMessageLink('file://localhost/Applications/')).toBe(true)
  expect(followMessageLink('file:///C:/Users/me/a%20b.txt')).toBe(true)
  await vi.waitFor(() => expect(openIn).toHaveBeenCalledTimes(3))
  // Each opens on its own: the order they reach main is not the order they were clicked in.
  expect(openIn.mock.calls.map(([asked]) => asked)).toEqual(expect.arrayContaining([
    { app: 'finder', path: '/Users/Shared' },
    { app: 'finder', path: '/Applications' },
    { app: 'finder', path: 'C:/Users/me/a b.txt' },
  ]))
  expect(extensionsOpenLink).not.toHaveBeenCalled()
  expect(notify).not.toHaveBeenCalled()
})

it('says the file is not on this computer when it is not', async () => {
  openIn.mockResolvedValue({ success: false, error: 'ENOENT', missing: true })
  expect(followMessageLink('file:///Users/Shared/gone.txt')).toBe(true)
  await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
  expect(notify.mock.calls[0]![0]).toMatchObject({ tier: 'error', title: expect.stringMatching(/isn't on this computer|这台电脑上没有这个文件/) })
})

it('leaves a file: link that names no absolute path here to the other link openers', () => {
  expect(followMessageLink('file://nas/share/a.md')).toBe(false)
  expect(followMessageLink('file:Applications')).toBe(false)
  expect(openIn).not.toHaveBeenCalled()
})

it('leaves file: to a page preview\'s own opener: only a message link is this computer\'s path', () => {
  expect(followLink('file:///tmp/a.html')).toBe(false)
  expect(openIn).not.toHaveBeenCalled()
})

it('opens a login request for the configured backend in the desktop approval sheet only', async () => {
  extensionsOpenLink.mockResolvedValue({ kind: 'opened' })
  expect(followMessageLink('https://other.invalid/functions/v1/server-login?code=ABCDEF')).toBe(false)
  expect(followMessageLink('http://supabase.test.local/functions/v1/server-login/other?code=ABCDEF')).toBe(false)
  expect(followMessageLink('http://supabase.test.local/functions/v1/server-login?code=ABCDEF')).toBe(true)
  await vi.waitFor(() => expect(extensionsOpenLink).toHaveBeenCalledTimes(1))
  expect(extensionsOpenLink).toHaveBeenCalledWith({ target: { kind: 'server-login', code: 'ABCDEF' } })
})

it('opens a group invite or contact link of this app where a scan of its code goes, and leaves another site\'s /j/ to the browser', async () => {
  const { createGroupInviteQrPayload, createContactQrPayload, createGuguQrUrl } = await import('@gugu/core/shared/qrPayload')
  const asked: unknown[] = []
  const take = (event: Event) => {
    const detail = (event as CustomEvent<{ target: unknown; resolve: () => void }>).detail
    event.preventDefault()
    asked.push(detail.target)
    detail.resolve()
  }
  window.addEventListener('gugu:open-link-target', take)
  try {
    const token = '0123456789abcdef0123456789abcdef'
    expect(followMessageLink(createGuguQrUrl(createGroupInviteQrPayload(200123, token)))).toBe(true)
    expect(followMessageLink(createGuguQrUrl(createContactQrPayload(108369)))).toBe(true)
    expect(followMessageLink('gugu-beta://open/j/?108369')).toBe(true)
    expect(followMessageLink('https://example.com/j/?2024')).toBe(false)
    expect(asked).toEqual([
      { kind: 'share', route: { nav: 'group_join', publicId: 200123, joinToken: token } },
      { kind: 'share', route: { nav: 'add_friend', query: '108369' } },
      { kind: 'share', route: { nav: 'add_friend', query: '108369' } },
    ])
    expect(extensionsOpenLink).not.toHaveBeenCalled()
  } finally { window.removeEventListener('gugu:open-link-target', take) }
})

it('hands a team invitation of this app to the invitation inbox, and leaves another site\'s page to the browser', () => {
  const asked: unknown[] = []
  const take = (event: Event) => {
    const detail = (event as CustomEvent<{ target: unknown; resolve: () => void }>).detail
    event.preventDefault()
    asked.push(detail.target)
    detail.resolve()
  }
  window.addEventListener('gugu:open-link-target', take)
  try {
    const page = `https://gugu.nextmind.space/team/invite?region=cn#invitation_token=${'d'.repeat(64)}`
    expect(followMessageLink(page)).toBe(true)
    expect(followMessageLink('gugu-dev://team/invite?region=cn#invitation_token=short')).toBe(true)
    expect(followMessageLink(`https://example.com/team/invite?region=cn#invitation_token=${'d'.repeat(64)}`)).toBe(false)
    expect(asked).toEqual([
      { kind: 'team-invitation', link: page },
      { kind: 'team-invitation', link: 'gugu-dev://team/invite?region=cn#invitation_token=short' },
    ])
    expect(extensionsOpenLink).not.toHaveBeenCalled()
  } finally { window.removeEventListener('gugu:open-link-target', take) }
})
