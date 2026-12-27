import { useState } from 'react'
import { useCapabilitySet } from '../../lib/installationCapabilities'
import { SIGN_IN_METHODS, type SignInMethod } from './signInMethods'

/** The ways this server offers, the one chosen, and what was typed for each. */
export function useSignInMethod({ needsConsent, ownServer }: { needsConsent: boolean; ownServer: boolean }) {
  const declared = useCapabilitySet()
  // A way the server has to declare makes accounts with its first code, so it waits where signing up asks for consent; and
  // a server whose address is being joined has not said what it offers.
  const offered = SIGN_IN_METHODS.filter(method => !method.requires || declared.has(method.requires) && !needsConsent && !ownServer)
  const [chosen, choose] = useState<SignInMethod['id']>('email')
  const method = offered.find(candidate => candidate.id === chosen) ?? offered[0]!
  const [typed, setTyped] = useState<Partial<Record<SignInMethod['id'], string>>>({})
  return {
    method,
    others: offered.filter(candidate => candidate !== method),
    value: typed[method.id] ?? '',
    setValue: (value: string) => setTyped(before => ({ ...before, [method.id]: value })),
    clear: () => setTyped({}),
    choose,
  }
}
