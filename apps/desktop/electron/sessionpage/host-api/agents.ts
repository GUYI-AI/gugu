// The front door through which the desktop main process reaches the session backend's list of agents people can pick.
// Re-exports only: root code imports these names from here, never from ../session directly.
export { listPlugins } from '../../session/main/core/agents/plugin-registry'
