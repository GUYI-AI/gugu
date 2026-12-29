import { act } from 'react'

/**
 * One press of the Android back key, as MainActivity.dispatchBackToWeb asks the page (apps/mobile/android): true when a
 * layer took it; false is where the app exits.
 */
export async function pressSystemBack(): Promise<boolean> {
  const shell = window as Window & { __guguNativeBackHandled?: boolean }
  await act(async () => {
    shell.__guguNativeBackHandled = false
    window.dispatchEvent(new CustomEvent('gugu:native-back'))
  })
  return shell.__guguNativeBackHandled === true
}
