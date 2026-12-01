// The assistant App's rules state on this machine (assistant-rules-root.ts), hung on IPC for the window.
import { BrowserWindow, ipcMain } from 'electron'
import { ASSISTANT_HOME_CHANNELS } from '../shared/assistant-home-ipc'
import { assistantRulesState, onAssistantRulesState } from './assistant-rules-root'

export function installAssistantHome(): void {
  ipcMain.handle(ASSISTANT_HOME_CHANNELS.rulesState, () => assistantRulesState())
  onAssistantRulesState((state) => {
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(ASSISTANT_HOME_CHANNELS.rulesStateChanged, state)
  })
}
