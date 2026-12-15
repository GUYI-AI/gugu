import { renameSync, writeFileSync } from 'node:fs';

export function writeProjectMigrationRecord(file: string, record: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, file);
}
