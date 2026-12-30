import { readUserSettingsConfig, updateUserSettingsKey, type SettingsTableClient } from '@gugu/core/cloud/userSettings'
import { listenAccount } from './connection'
import { identityDb } from './supabase'
import { replica, replicaAccount } from './replica'
import { editCategories, readCategories, type CategoryEdit } from './contactGrouping'

// A separate account row, like the prompt library. The list grows with the directory
// and does not go in the startup snapshot. A settings broadcast is only an invalidation.
const scope = 'contact-groups'
const client = () => identityDb as unknown as SettingsTableClient

export const contactCategories = replica({
  name: 'contactCategories',
  scope: 'account',
  fresh: Infinity,
  toldBy: 'events',
  networkRead: async ({ signal }, owner: string) =>
    readCategories((await readUserSettingsConfig(client(), owner, scope, signal)).items),
  watch: {
    start: owner => listenAccount(owner, 'setting_changed', payload => {
      const row = (payload as { setting?: { scope?: unknown } } | null)?.setting
      if (row?.scope === scope) void contactCategories.refresh()
    }),
  },
})

export async function saveCategories(edits: CategoryEdit[]) {
  if (!edits.length) return
  const owner = replicaAccount().id
  if (!owner) throw new Error('Not signed in')
  await updateUserSettingsKey(client(), owner, scope, 'items', value => edits.reduce(editCategories, readCategories(value)))
  // Another device may already have written past this response. Read after success,
  // even when the private broadcast arrived before the write answered.
  if (replicaAccount().id === owner) await contactCategories.refresh()
}
