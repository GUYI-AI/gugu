// The delivery bridge as the device builds it: the provider-native session id behind the #3641 context key is read from
// the session store here, so the main process passes only its own hooks.
import { providerSessionIdForSession } from '../session/main/core/sessions/provider-session-id'
import { createSessionpageDeliveryBridge } from './session-injection'

type DeliveryBridgeOptions = NonNullable<Parameters<typeof createSessionpageDeliveryBridge>[1]>

export function createDeviceDeliveryBridge(
  localDelivery: Parameters<typeof createSessionpageDeliveryBridge>[0],
  options: Omit<DeliveryBridgeOptions, 'providerSessionIdForSession'>,
): ReturnType<typeof createSessionpageDeliveryBridge> {
  return createSessionpageDeliveryBridge(localDelivery, { ...options, providerSessionIdForSession })
}
