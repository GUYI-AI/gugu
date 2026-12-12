import { useEffect } from 'react'
import { readDevicePreferences, useDevicePreferences, writeDevicePreferences } from '../devicePreferences'
import { readLastSeenVersion } from '../devices/releaseNotes'

/** Run before release notes record this launch's version. The answer is then just a device preference. */
export function initializeGroupDetailsEntryHint(): void {
  if (readDevicePreferences().groupDetailsEntryHint !== null) return
  writeDevicePreferences({ groupDetailsEntryHint: readLastSeenVersion() !== null })
}

export function useGroupDetailsEntryHint(): boolean {
  return useDevicePreferences().groupDetailsEntryHint === true
}

/** Complete the tour when Details is actually on screen, including a restored tab, never a hidden retained page. */
export function useGroupDetailsEntryHintCompletion(groupDetailsVisible: boolean): void {
  useEffect(() => {
    if (groupDetailsVisible) writeDevicePreferences({ groupDetailsEntryHint: false })
  }, [groupDetailsVisible])
}
