import type { PluginListenerHandle } from '@capacitor/core'

/** A Capacitor listener as an unsubscribe function, which may run before the plugin has registered the listener. */
export function pluginSubscription(
  add: (live: () => boolean) => Promise<PluginListenerHandle>,
  onError: (error: unknown) => void = () => undefined,
): () => void {
  let active = true
  let handle: PluginListenerHandle | null = null
  void add(() => active).then((registered) => {
    handle = registered
    if (!active) void registered.remove().catch(onError)
  }, onError)
  return () => {
    if (!active) return
    active = false
    if (handle) void handle.remove().catch(onError)
  }
}
