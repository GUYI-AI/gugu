// The front door through which the desktop main process (main.ts) reaches the session backend for machine file streams and byte previews.
// Re-exports only: root code imports these names from here, never from ../session directly.
export { MACHINE_FILE_STREAM, setMachineFileStreams } from '../../session/main/core/files/machine-file-streams'
export const loadPreviewProtocol = () => import('../../session/main/core/files/preview-protocol')
