/**
 * What the system share sheet is told a shared file is: the file's own answer, not the type its message's text carries.
 * Android hands the type to the chooser as the Intent's type, so a video typed text/plain is offered to text apps.
 */
import { expect, it } from 'vitest'
import type { ResolvedFile } from '@gugu/core/shared/fileResolver'
import { resolveSharePlan } from '../../../../apps/desktop/src/lib/session/shareToApps'

const answer = (content_type: string) => ({ status: 'ready', revision: { content_type } }) as unknown as ResolvedFile

it('shares a file as the type its own answer says, over the type in its message', async () => {
  const payload = await resolveSharePlan({ files: [{ source: { kind: 'item', itemId: 'i1' }, name: 'clip.MP4', mimeType: 'text/plain' }] },
    async () => answer('video/mp4'))
  expect(payload.files?.[0]?.mimeType).toBe('video/mp4')
})

it('keeps the message type when the answer is generic, and says none when neither has one', async () => {
  const source = { kind: 'item' as const, itemId: 'i1' }
  expect((await resolveSharePlan({ files: [{ source, name: 'a.pdf', mimeType: 'application/pdf' }] }, async () => answer('application/octet-stream'))).files?.[0]?.mimeType)
    .toBe('application/pdf')
  expect((await resolveSharePlan({ files: [{ source, name: 'a' }] }, async () => answer(''))).files?.[0]).not.toHaveProperty('mimeType')
})
