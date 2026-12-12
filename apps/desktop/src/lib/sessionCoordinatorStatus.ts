/** Where the renderer's session stands; a leaf so store/auth can name it without importing the coordinator. */
export type SessionCoordinatorStatus = 'boot-restoring' | 'authenticated' | 'degraded' | 'anonymous' | 'expired'
