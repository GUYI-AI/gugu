import { net } from 'electron'

/**
 * Whether this computer's system says it is online (Electron's net.isOnline): a judgement only, for a read deciding
 * whether to spend retries on a line, never a request. It lives with the egress, the one place main reaches the network.
 */
export const systemOnline = (): boolean => net.isOnline()
