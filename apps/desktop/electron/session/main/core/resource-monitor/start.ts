import { app } from 'electron';
import { clearTraceLeftovers } from './capture';
import { setMacFootprintReader } from './footprint';

/**
 * The resource monitor's start in the desktop main process. On macOS it reads phys_footprint through the native helper
 * `macFootprint` hands over (null while the helper is missing: RSS, labelled as such). A raw resource trace left by a
 * crash mid-recording (it can hold full URLs) does not outlive the next start: the returned promise is that clearing,
 * once the app is ready.
 */
export function startResourceMonitor(macFootprint: Parameters<typeof setMacFootprintReader>[0]): Promise<void> {
  if (process.platform === 'darwin') setMacFootprintReader(macFootprint);
  return app.whenReady().then(clearTraceLeftovers);
}
