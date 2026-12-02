export type AppCloudRealtimeSubscriber = (
  topic: string,
  event: string,
  onPayload: (payload: Record<string, unknown>) => void,
  onStatus: (status: string) => void,
) => Promise<() => Promise<void>>;

let subscribe: AppCloudRealtimeSubscriber | undefined;

export function bindAppCloudRealtime(host: AppCloudRealtimeSubscriber): void {
  subscribe = host;
}

export const subscribeAppCloudRealtime: AppCloudRealtimeSubscriber = (...args) => {
  if (!subscribe) throw new Error('App cloud realtime is not wired to its host');
  return subscribe(...args);
};
