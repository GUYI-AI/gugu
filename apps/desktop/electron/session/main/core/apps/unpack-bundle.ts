import * as fs from 'node:fs';
import * as path from 'node:path';
import JSZip from 'jszip';
import { archiveRefusal, unpackedTooMuch } from '@shared/extensions/bundle-checks';

/**
 * 解开归档。
 *
 * 逐条判路径,一条不合规就**整包拒绝**(见 `bundleEntryRejection` 的理由)。
 * 写文件是我们自己写的 —— 不经过任何「按归档里的属性还原」的路径,所以归档里即便标了
 * 符号链接或可执行位,落到磁盘上的也只是普通文件。这是与本地安装(刻意保留符号链接)
 * 的关键区别:那边的文件夹是用户自己的,这边的包没有任何人看过。
 *
 * 字节是**边解边数**的:一条超过上限当场停,❌ 不是整个文件解完到内存再数 —— 一个 25 MiB 的包
 * 放一个能胀到几个 G 的文件,后一种数法还没跑到就先把内存吃了。
 */
export async function unpackBundle(bytes: Uint8Array, targetDir: string, maxEntries?: number): Promise<void> {
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files);
  // 先把条目数和每条路径都判一遍,再落第一个字节:一个包里有一条越界路径,它整体就不可信。判据共享(手机装包同一份,L9)。
  const refusal = archiveRefusal(entries.map((entry) => entry.name), maxEntries);
  if (refusal) throw new Error(refusal);
  let unpacked = 0;
  for (const entry of entries) {
    const destination = path.join(targetDir, entry.name);
    if (entry.dir) {
      fs.mkdirSync(destination, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const source = entry.nodeStream('nodebuffer');
      const sink = fs.createWriteStream(destination);
      let failed = false;
      const fail = (error: Error) => {
        if (failed) return;
        failed = true;
        source.unpipe(sink);
        sink.destroy();
        // jszip 的流是自家实现,不带 destroy;pause 之后不再产出。
        (source as { pause?: () => void }).pause?.();
        reject(error);
      };
      source.on('data', (chunk: Buffer) => {
        unpacked += chunk.byteLength;
        const tooMuch = unpackedTooMuch(unpacked);
        if (tooMuch) fail(new Error(tooMuch));
      });
      source.on('error', fail);
      sink.on('error', fail);
      sink.on('finish', () => {
        if (!failed) resolve();
      });
      source.pipe(sink);
    });
  }
}
