import { commandRegistry } from '@renderer/lib/commands/registry'
import { heldRestoreCount } from '@renderer/features/chats/chat-tabs/chat-tab-restores'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'

/**
 * @@@registry-sizes - the long-lived tables components register into. Mount, unmount, and every size is back where it
 * was: a table that keeps growing holds unmounted components' closures and everything their scopes reach (Air 12-16
 * heap: whole message lists). A new table of component registrations joins this list.
 */
export function registrySizes() {
  return {
    commandProviders: commandRegistry.providerCount,
    tabRestores: heldRestoreCount(),
    annotationBindings: sessionAnnotations.boundCount(),
  }
}
