import { createContext, useContext } from 'react'
import { publicAssetPath } from '@gugu/core/shared/ui/publicAssets'
import { isSupportDm, type CustomerSupport } from './customerSupport'

export const SupportContext = createContext<{
  customer: CustomerSupport
  name: string
  reread: () => Promise<CustomerSupport | null>
} | null>(null)

export const supportAvatar = publicAssetPath('/assets/app/gugu-icon-512.png')

export function useSupport() {
  return useContext(SupportContext)
}

export function useSupportDm(chat: Parameters<typeof isSupportDm>[0]) {
  const support = useSupport()
  return isSupportDm(chat, support?.customer) ? support : null
}
