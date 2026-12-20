import { useCallback } from 'react';
import { appGivenSlotKey, readShellSlots, type AppGivenSlotProps } from '@/lib/shellSlots';

/**
 * 「谁可以使用」 is drawn from the person's chat list, rosters and identities, which live in the shell; the App's page here is
 * in the session page's own React root, where they never arrive (it waited on them for ever). So this page only leaves a slot,
 * and the shell portals AppGivenSection into it (components/appBundle/AppGivenSlotHost.tsx, lib/session/shellSlots.ts).
 * ❌ Nothing goes inside it from this side.
 */
export function AppGivenSlot(props: AppGivenSlotProps) {
  const key = appGivenSlotKey(props);
  const ref = useCallback((element: HTMLDivElement | null) => readShellSlots()?.setSlot(key, element), [key]);
  return <div ref={ref} data-app-given-slot={props.extensionId} />;
}
