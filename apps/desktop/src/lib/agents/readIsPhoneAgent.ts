import { isKnownPhone } from '@/hooks/useKnownPhoneAgent'
import { readPeopleInto } from '../account/readPeopleInto'
import { readIdentityDirectoryBridge } from '../identityDirectoryBridge'
import type { AccountImRepository } from '../imRepository'
import { rendererLogger } from '../log'

const log = rendererLogger('agents/phone-agent')

/** `useKnownPhoneAgent` for an action. A fresh install has not read this agent's profile yet; not read is not "no phone", so read it. */
export async function readIsPhoneAgent(agentId: string, repository: () => Promise<AccountImRepository>): Promise<boolean> {
  const held = readIdentityDirectoryBridge()?.getProfiles()?.[agentId]
  if (held) return isKnownPhone(held.device_id)
  try {
    const [read] = await readPeopleInto(await repository(), [agentId])
    return isKnownPhone(read?.device_id ?? null)
  } catch (error) {
    log.warn({ agentId, error }, 'reading the agent device failed')
    return false
  }
}
