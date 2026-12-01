// The front door through which the desktop main process (main.ts) reaches the session backend for the Apps' tools runtime and the cloud App market.
// Kept apart from app-host.ts so main.ts loads these two modules at the same point in its import order as before.
// Re-exports only: root code imports these names from here, never from ../session directly.
export { toolsRuntimePath } from '../../session/main/core/extensions/app-runtime-dir'
export { cloudExtensionMarket } from '../../session/main/core/extensions/market-catalog-root'
