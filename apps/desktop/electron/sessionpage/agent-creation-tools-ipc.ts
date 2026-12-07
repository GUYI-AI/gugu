import { handleIpc } from '@gugu/core/shared/ipcError'
import { listAgentCreationTools } from './host-api/session-state'
import { ipcMain } from 'electron'

export function registerAgentCreationToolsIpc(): void {
  handleIpc(ipcMain, 'agent-creation-tools:list', () => listAgentCreationTools())
}
