import { resolve, sep } from 'node:path';

/** One folder however it is spelled (a trailing separator, `.` segments): how a group's mounts on this machine are matched. */
export const folderKey = (path: string) => resolve(path).replace(/[\\/]+$/, '') || sep;
