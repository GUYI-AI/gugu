import { buildExtensionEnvelope, formatDeliveryTimestamp } from '@gugu/core/local/agent/deliveryEnvelope';

export function extensionEnvelope(app: { extensionId: string; extensionName: string }) {
  return (messageId: string, content: string) => buildExtensionEnvelope({
    extensionId: app.extensionId, extensionName: app.extensionName, messageId, content, at: formatDeliveryTimestamp(new Date().toISOString()),
  });
}
