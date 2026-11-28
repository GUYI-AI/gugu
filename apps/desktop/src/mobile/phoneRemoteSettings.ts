import { platform } from '@/platform'
import type { rpcOn } from '@/session/renderer/lib/ipc'
import { machineRpc } from '@/components/session-watch/sessionpage-rpc'
import { routeRemoteSettings } from '@/session/renderer/features/settings/app-settings-client'

// The phone has no machine client: another machine's settings go through that machine's session-page channel
// (one route per shell, set as the phone shell loads).
if (!platform.capabilities.agentRuntime) routeRemoteSettings((host) => machineRpc(host) as unknown as ReturnType<typeof rpcOn>)
