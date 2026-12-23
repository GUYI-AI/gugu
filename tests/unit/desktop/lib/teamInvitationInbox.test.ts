// The team invitation inbox has one parse (invitation-state.ts `receive`): a link the system opened and a link pasted
// in go the same way.
import { expect, it } from 'vitest'
import { createTeamInvitationInbox } from '../../../../apps/desktop/src/features/team/invitation-state'

const link = (token: string) => `gugu-dev://team/invite?region=cn#invitation_token=${token}`

it('takes an opened and a pasted link through the same parse', () => {
  let opened: ((raw: string) => void) | null = null
  const inbox = createTeamInvitationInbox(receive => { opened = receive; return () => {} })
  inbox.start()
  opened!(link('a'.repeat(64)))
  expect(inbox.readLink()?.token).toBe('a'.repeat(64))
  expect(inbox.receive(link('b'.repeat(64)))).toBe(true)
  expect(inbox.readLink()?.token).toBe('b'.repeat(64))
  expect(inbox.getSnapshot()).toMatchObject({ pending: true, invalid: false })
})

it('leaves the inbox as it is for what is no invitation link, and marks a malformed one invalid', () => {
  const inbox = createTeamInvitationInbox(() => () => {})
  expect(inbox.receive('https://example.com/not-an-invitation')).toBe(false)
  expect(inbox.getSnapshot()).toMatchObject({ pending: false, invalid: false })
  expect(inbox.receive('gugu-dev://team/invite?region=cn#invitation_token=short')).toBe(true)
  expect(inbox.getSnapshot()).toMatchObject({ pending: false, invalid: true })
})

it('takes the site\'s invitation page, the link 「复制邀请」 copies, as the App link it carries', () => {
  const inbox = createTeamInvitationInbox(() => () => {})
  expect(inbox.receive(`https://gugu.nextmind.space/team/invite?region=hk#invitation_token=${'c'.repeat(64)}`)).toBe(true)
  expect(inbox.readLink()).toEqual({ token: 'c'.repeat(64), region: 'hk' })
  expect(inbox.receive('https://user@gugu.nextmind.space/team/invite?region=cn#invitation_token=x')).toBe(false)
})
