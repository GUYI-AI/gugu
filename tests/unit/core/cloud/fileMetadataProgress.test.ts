import { expect, it, vi } from 'vitest'
import { createFileMetadataLoader } from '../../../../packages/core/src/cloud/fileMetadata'

it('tells every reader of a batch how it goes, each that asked for the same file too', async () => {
  const load = vi.fn(async (context: Parameters<Parameters<typeof createFileMetadataLoader>[0]>[0], refs: { item_id: string }[]) => {
    context.progress?.(0, 0, true)
    return { files: refs.map(ref => ({ ref })) }
  })
  const loader = createFileMetadataLoader(load as never)
  const actor = { actorId: 'reader', accountId: 'owner' }
  const first = vi.fn(), again = vi.fn(), other = vi.fn()
  await Promise.all([
    loader({ ref: { item_id: 'a' }, actor, progress: first }),
    loader({ ref: { item_id: 'a' }, actor, progress: again }),
    loader({ ref: { item_id: 'b' }, actor, progress: other }),
  ])
  expect(load).toHaveBeenCalledTimes(1)
  for (const told of [first, again, other]) expect(told).toHaveBeenCalledWith(0, 0, true)
})
