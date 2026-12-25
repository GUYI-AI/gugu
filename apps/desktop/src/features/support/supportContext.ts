import { createContext, useContext } from 'react'
import { isSupportDm, type CustomerSupport } from './customerSupport'

export const SupportContext = createContext<CustomerSupport | null>(null)

export function useSupport() {
  return useContext(SupportContext)
}

export function useSupportDm(chat: Parameters<typeof isSupportDm>[0]) {
  const support = useSupport()
  return isSupportDm(chat, support) ? support : null
}
