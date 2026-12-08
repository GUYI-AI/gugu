import { beforeEach, describe, expect, it, vi } from 'vitest'

// The account's `user` settings row, in memory: what readOwnSettings / updateOwnSettings read and write.
const row = vi.hoisted(() => ({ config: {} as Record<string, unknown> }))
vi.mock('./ownSettings', () => ({
  readOwnSettings: async () => row.config,
  updateOwnSettings: async (_userId: string, _scope: string, edit: (config: Record<string, unknown>) => Record<string, unknown>) => {
    row.config = edit(row.config)
  },
  useOwnUserSetting: () => ({ state: 'unknown' }),
}))
vi.mock('./log', () => ({ rendererLogger: () => ({ error: () => {} }) }))
const { dismissSampleProject, enrollSampleProject, readSampleProject } = await import('./sampleProject')

/** What the account holds once the sample became its group: the hand-off writes the tombstone (sample-conversion). */
const BECAME = { version: 2, dismissed: true, projectId: 'project-1', chatId: 'chat-of-the-sample' }

beforeEach(() => { row.config = {} })

describe('a sample that became a group, then deleted (dev mgmt 12-06: deleting it is for good)', () => {
  it('stays gone: the group being gone brings nothing back, on this window or the first run of another device', async () => {
    row.config = { sampleProject: BECAME }
    // Another device leaves its first-run intro: an existing key is kept, ❌ enrolled again.
    await enrollSampleProject('u1')
    expect(row.config.sampleProject).toEqual(BECAME)
    expect(await readSampleProject('u1')).toEqual(BECAME)
    // A second removal (a late settle after the hand-off) keeps the same tombstone.
    await dismissSampleProject('u1')
    expect(row.config.sampleProject).toEqual(BECAME)
  })

  it('a fresh account is enrolled once; removing the sample keeps the key as a tombstone that enrolling never revives', async () => {
    await enrollSampleProject('u1')
    expect(row.config.sampleProject).toEqual({ version: 1, dismissed: false })
    await dismissSampleProject('u1')
    await enrollSampleProject('u1')
    expect(row.config.sampleProject).toEqual({ version: 1, dismissed: true })
  })
})
