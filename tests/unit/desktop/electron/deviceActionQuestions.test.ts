// What a device action asks before it goes ahead, in the App's language. The Chinese of each question is asserted with
// its action (deviceActionsCalendar.test.ts and the others); here the English, and that no text is missing in either.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { FamilyContext } from '../../../../apps/desktop/electron/device-actions/catalog'
import { createAllFamilies } from '../../../../apps/desktop/electron/device-actions/families'
import { HostLocaleStore, installHostLocaleStore } from '../../../../apps/desktop/electron/host-locale-store'
import { hostCatalog } from '../../../../apps/desktop/shared/host-localization'

const HAN = /\p{Script=Han}/u
const action = (name: string) => createAllFamilies().flatMap(family => family.actions).find(one => one.name === name)!
const asked = (name: string, args: Record<string, unknown>) => action(name).question!(args)
/** Runs an action whose question needs what the Mac holds; `held` answers the helper's reads. */
async function askedWith(name: string, args: Record<string, unknown>, held: Record<string, unknown>) {
  const macHelper = () => ({ call: async (method: string) => held[method] })
  const ctx = { deps: { macHelper, now: () => new Date(2026, 9, 15, 10) }, signal: new AbortController().signal, note: () => undefined }
  const outcome = await action(name).run(args, ctx as unknown as FamilyContext & { callId: string })
  return outcome.ok ? undefined : outcome.confirm?.question
}

beforeEach(() => installHostLocaleStore(new HostLocaleStore(() => ['en-US'])))

describe('device action questions in English', () => {
  it.each([
    ['mail.messages.delete', { messageIds: [1, 2], subjects: ['Invoice', ''] }, 'Move these emails (2) to the Trash? "Invoice" "(no subject)"'],
    ['mail.reply', { messageId: 1, subject: 'Report', content: 'Thanks' }, 'Reply to the sender of "Report"? Your reply: "Thanks"'],
    ['mail.reply', { messageId: 1, subject: 'Report', replyAll: true, sendImmediately: false }, 'Save a draft reply to the sender and all recipients of "Report"? (no text)'],
    ['mail.forward', { messageId: 1, subject: 'Report', to: ['a@x.com', 'b@x.com'], content: 'FYI' }, 'Forward the email "Report" to a@x.com, b@x.com? With the message: "FYI"'],
    ['imessage.send', { to: 'a@b.com', text: 'hi' }, 'Send an iMessage to a@b.com: "hi"?'],
    ['imessage.send', { to: 'a@b.com', text: 'hi', files: ['/x/plan.pdf'] }, 'Send an iMessage to a@b.com: "hi", with these files: plan.pdf?'],
    ['imessage.send_file', { to: 'a@b.com', paths: ['/x/plan.pdf', '/x/b.png'], text: 'here' }, 'Send these files to a@b.com by iMessage: plan.pdf, b.png? With the message: "here"'],
    ['notes.delete', { id: 'n', name: 'Old' }, 'Delete the note "Old"? (It goes to Recently Deleted first.)'],
    ['shortcuts.run', { name: 'Morning' }, 'Run the shortcut "Morning" on this computer?'],
    ['fs.trash', { path: '/x/a.txt' }, 'Move "/x/a.txt" to the Trash?'],
    ['fs.trash', { path: ['/x/a', '/x/b'] }, 'Move these 2 items to the Trash?\n· /x/a\n· /x/b'],
    ['script.shell', { script: 'ls', cwd: '/x' }, 'Run this zsh script on this computer? (in /x)\nls'],
  ])('%s', (name, args, question) => {
    expect(asked(name, args)).toBe(question)
  })

  it('names what the calendar and the reminders hold, with dates as English writes them', async () => {
    const event = { event_id: 'E', title: 'Weekly', start: '2026-10-16T15:00:00', end: '2026-10-16T16:00:00', all_day: false, calendar: 'Work', calendar_id: 'c', recurring: false }
    expect(await askedWith('calendar.events.delete', { event_id: 'E' }, { 'calendar.events.get': { ...event, attendee_count: 3 } }))
      .toBe('Delete the event "Weekly" (Oct 16, 15:00–16:00)? Its attendees (3) may be notified.')
    expect(await askedWith('calendar.events.delete', { event_id: 'E', span: 'future' }, { 'calendar.events.get': { ...event, start: '2027-01-02T15:00:00', recurring: true } }))
      .toBe('Delete the Jan 2, 2027, 15:00 occurrence of the repeating event "Weekly" and all later ones?')
    expect(await askedWith('calendar.events.create', { title: 'Plan', start: '2026-10-16T15:00:00' }, { 'calendar.events.list': { events: [event] } }))
      .toBe('That time already has "Weekly" (Oct 16, 15:00–16:00). Create "Plan" anyway?')
    expect(await askedWith('calendar.calendars.delete', { calendar_id: 'c' }, { 'calendar.calendars.get': { name: 'Work', source: { name: 'iCloud' }, is_default: true } }))
      .toBe('Delete the calendar "Work" (iCloud) and all the events in it? This cannot be undone. New events go to this calendar by default.')
    expect(await askedWith('reminders.delete', { reminder_id: 'r' }, { 'reminders.items.get': { title: 'Milk', list: 'Shopping', due: '2026-10-16' } }))
      .toBe('Delete the reminder "Milk" (in "Shopping", due Oct 16)?')
  })

  it('has every text in both languages, with the same values to fill in', () => {
    const flat = (locale: 'zh-CN' | 'en-US') => {
      const { contacts, ...own } = hostCatalog(locale).deviceQuestions
      return { ...own, ...Object.fromEntries(Object.entries(contacts).map(([key, text]) => [`contacts.${key}`, text])) } as Record<string, string>
    }
    const [chinese, english] = [flat('zh-CN'), flat('en-US')]
    const slots = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort()
    expect(Object.keys(english)).toEqual(Object.keys(chinese))
    for (const [key, text] of Object.entries(english)) {
      expect(text, key).not.toMatch(HAN)
      expect(slots(text), key).toEqual(slots(chinese[key]!))
    }
  })

  it('gives the Mac helper every contact text it asks for', () => {
    const swift = readFileSync(path.resolve(__dirname, '../../../../apps/desktop/native/mac-helper/Sources/GuguMacHelper/Contacts.swift'), 'utf8')
    const used = [
      ...[...swift.matchAll(/\bask\("(\w+)"/g)].map(([, key]) => key!),
      ...[...swift.matchAll(/ScalarField\(param: "(\w+)"/g)].map(([, key]) => key!),
      ...[...swift.matchAll(/try diff\(\w+, "(\w+)"/g)].map(([, key]) => key!),
    ]
    expect([...new Set(used)].sort()).toEqual(Object.keys(hostCatalog('en-US').deviceQuestions.contacts).sort())
  })
})
