import { supabase } from '../supabase';
import { subscribeAuthenticatedElectronRealtimeChannel, type ElectronManagedRealtimeChannel } from '../realtime-channel';
import { bindAppCloudRealtime } from '../session/main/core/extensions/app-cloud-realtime';

export function wireAppCloudRealtime(): void {
  bindAppCloudRealtime((topic, event, onPayload, onStatus) => {
    const create = () =>
      (supabase.channel(topic, { config: { private: true, broadcast: { self: false, ack: true } } }) as unknown as {
        on(kind: 'broadcast', filter: { event: string }, fn: (message?: { payload?: Record<string, unknown> }) => void): ElectronManagedRealtimeChannel;
      }).on('broadcast', { event }, (message) => onPayload(message?.payload ?? {}));
    return subscribeAuthenticatedElectronRealtimeChannel(
      { realtime: supabase.realtime, removeChannel: (channel) => supabase.removeChannel(channel as never) },
      create(),
      { label: `cloud:${topic}`, createChannel: create, onStatus },
    );
  });
}
