import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SupportedLocale } from '@gugu/session-shared/format';
import type { ExampleId, PreparedExample } from '@shared/core/app/first-screen';
import { EXAMPLE_FILES } from '@shared/core/app/example-files';
import { ensureWorkFolder } from './work-folder';

/**
 * `~/Gugu/sample-<id>` with that example's data in it in the app's language, made when it is not there yet, and the data file's name. ASCII, for the same reason as
 * `~/Gugu` (work-folder.ts). A file already there is kept: the person may have changed it.
 */
export async function prepareExample(home: string, id: ExampleId, locale: SupportedLocale): Promise<PreparedExample> {
  const folder = join(await ensureWorkFolder(home), `sample-${id}`);
  await mkdir(folder, { recursive: true });
  for (const [name, content] of Object.entries(EXAMPLE_FILES[locale][id])) {
    await writeFile(join(folder, name), content, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
  }
  return { folder, file: Object.keys(EXAMPLE_FILES[locale][id])[0] ?? null };
}
