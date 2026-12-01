import { defineEvent } from '@shared/lib/ipc/events';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import type { SessionAppPageState } from '@shared/browser-session-app-page';

export const liveWindowPacketChannel = defineEvent<{ watchId: string; packet: ProjectionHostPacket }>('live-window:packet');
export const liveWindowPageStateChannel = defineEvent<{ watchId: string; state: SessionAppPageState }>('live-window:page-state');
export const liveWindowSourcesChannel = defineEvent<{ watchId: string; sessionId: string }>('live-window:sources');
