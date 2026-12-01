// The front door through which the desktop main process (main.ts) reaches the session backend for project device links and workspaces.
// Re-exports only: root code imports these names from here, never from ../session directly.
export { linkProjectDevice } from '../../session/main/core/projects/project-device-link'
export const loadProjectUtils = () => import('../../session/main/core/projects/utils')
