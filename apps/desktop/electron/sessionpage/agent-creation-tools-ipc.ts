import { listAgentCreationTools } from './host-api/session-state'
import { ipcMain } from 'electron'

export function registerAgentCreationToolsIpc(): void {
  ipcMain.handle('agent-creation-tools:list', () => listAgentCreationTools())
}
