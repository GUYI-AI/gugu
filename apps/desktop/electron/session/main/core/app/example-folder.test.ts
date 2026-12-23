import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareExample } from './example-folder';

describe('prepareExample', () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'example-folder-')); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  it('writes the sample data into a folder of its own under the work folder', async () => {
    const { folder, file } = await prepareExample(home, 'sales');
    expect(folder).toBe(join(home, 'Gugu', 'sample-sales'));
    expect(file).toBe('示例销售表.csv');
    expect((await readFile(join(folder, '示例销售表.csv'), 'utf8')).split('\r\n')[0]).toBe('\uFEFF月份,地区,产品,销量,销售额');
  });

  it('keeps a file the person changed', async () => {
    const { folder } = await prepareExample(home, 'vacuums');
    const data = join(folder, '示例扫地机资料.csv');
    await writeFile(data, 'mine');
    await prepareExample(home, 'vacuums');
    expect(await readFile(data, 'utf8')).toBe('mine');
  });
});
