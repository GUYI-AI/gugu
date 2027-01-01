import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { useCreationIdentity } from '@renderer/features/sessions/creation-identity'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { createSelectStore } from '@/lib/selectStore'
import { publishShellStores } from '@/lib/shellStores'
import { contactsStore, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'

vi.mock('@renderer/lib/shell-port', async original => ({
  ...await original<object>(),
  shellPort: () => ({ ensureAgentAddress: async () => ({ agentUserId: 'created-agent' }) }),
}))

let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness?.cleanup()
  publishShellStores({ contacts: undefined })
})

function Identity({ phone }: { phone: boolean }) {
  const identity = useCreationIdentity(phone)
  return <>{identity.editor}<button data-testid="save-profile" onClick={() => phone
    ? identity.savePhonePicture('created-agent')
    : identity.savePicture({ projectId: 'project', sessionId: 'session' })}>Save</button></>
}

it.each([
  { phone: false, bio: '  负责审查代码  ', failed: false },
  { phone: true, bio: '整理会议纪要', failed: false },
  { phone: false, bio: '   ', failed: false },
  { phone: false, bio: '负责排期', failed: true },
])('saves the optional bio on the created agent ($phone, $bio, $failed)', async ({ phone, bio, failed }) => {
  const uploadAgentAvatar = vi.fn(async () => { if (failed) throw new Error('upload failed') })
  const updateAgentProfile = vi.fn(async () => {})
  publishShellStores({ contacts: createSelectStore(contactsStore({ uploadAgentAvatar, updateAgentProfile })) })
  harness = createReactHarness()
  await renderWithAppProviders(harness, <SessionLocalizationProvider><Identity phone={phone} /></SessionLocalizationProvider>)
  const field = page.getByTestId('creation-bio')
  await field.fill(bio)
  await userEvent.keyboard('{Enter}')
  expect(uploadAgentAvatar).not.toHaveBeenCalled()
  await page.getByTestId('save-profile').click()
  await until('profile saved', () => (failed ? updateAgentProfile : uploadAgentAvatar).mock.calls.length === 1)
  expect(uploadAgentAvatar).toHaveBeenCalledWith('created-agent', expect.any(File), bio.trim() ? { bio: bio.trim() } : undefined)
  if (failed) expect(updateAgentProfile).toHaveBeenCalledWith('created-agent', { bio: bio.trim() })
  else expect(updateAgentProfile).not.toHaveBeenCalled()
})
