import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEAD_REF, STAGED_REF } from '@shared/core/git/types';
import {
  EDITOR_CONFIRM_FILE_BYTES,
  EDITOR_HARD_MAX_FILE_BYTES,
} from '@renderer/lib/editor/file-size-limits';
import { TextModelRegistry } from './model-registry';
import { buildModelUri, EXTERNAL_MODEL_ROOT } from './model-uri';

const rpcState = vi.hoisted(() => ({
  indexContent: 'base' as string | null,
  refContent: 'base' as string | null,
  indexError: null as string | null,
  refError: null as string | null,
}));

const fileMocks = vi.hoisted(() => ({
  readFile: vi.fn(async () => ({
    success: true,
    data: { content: 'in the workspace', binary: false, truncated: false, totalSize: 16 },
  })),
  readExternalFile: vi.fn(async () => ({
    success: true,
    data: { content: '<h1>outside</h1>', binary: false, truncated: false, totalSize: 16 },
  })),
  writeFile: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ success: true, data: { success: true, bytesWritten: 1 } })),
  saveBuffer: vi.fn(async (..._args: unknown[]): Promise<void> => {}),
  clearBuffer: vi.fn(async (..._args: unknown[]): Promise<void> => {}),
  listBuffers: vi.fn(async (..._args: unknown[]): Promise<{ filePath: string; content: string; base: string | null }[]> => []),
  fileExists: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ success: true, data: { exists: true, isDirectory: false } })),
}));

vi.mock('@renderer/lib/ipc', () => ({
  rpc: {
    workspace: {
      gitWorktree: {
        getFileAtIndex: vi.fn(async () => rpcState.indexError ? ({ success: false, error: { type: 'git_error', message: rpcState.indexError } }) : ({
          success: true,
          data: { content: rpcState.indexContent },
        })),
        getFileAtRef: vi.fn(async () => rpcState.refError ? ({ success: false, error: { type: 'git_error', message: rpcState.refError } }) : ({
          success: true,
          data: { content: rpcState.refContent },
        })),
      },
      fs: {
        readFile: vi.fn(async () => ({
          success: true,
          data: { content: 'base', truncated: false, totalSize: 4 },
        })),
      },
      files: {
        readFile: fileMocks.readFile,
        readExternalFile: fileMocks.readExternalFile,
        writeFile: fileMocks.writeFile,
        fileExists: fileMocks.fileExists,
      },
      editor: {
        saveBuffer: fileMocks.saveBuffer,
        clearBuffer: fileMocks.clearBuffer,
        listBuffers: fileMocks.listBuffers,
      },
    },
  },
}));

describe('TextModelRegistry', () => {
  it('restores the saved viewport for an ordered pair of diff models', () => {
    const registry = new TextModelRegistry();
    const state = {
      original: null,
      modified: { ranges: [{ anchor: 4, head: 7 }], mainIndex: 0, scrollLeft: 10 },
      scrollTop: 25,
    };
    registry.saveDiffViewState('original', 'modified', state);

    expect(registry.restoreDiffViewState('original', 'modified')).toEqual(state);
    expect(registry.restoreDiffViewState('modified', 'original')).toBeUndefined();
  });

  it.each(['disk', 'git'] as const)('shares one %s model across concurrent registration', async type => {
    vi.useFakeTimers();
    try {
      const registry = new TextModelRegistry();
      const inputs = ['project', 'workspace', '/ws', 'shared.txt', 'plaintext', type] as const;
      const [first, second] = await Promise.all([registry.registerModel(...inputs), registry.registerModel(...inputs)]);
      expect(first).toBe(second);
      const modelUri = type === 'disk' ? registry.toDiskUri(first) : registry.toGitUri(first, HEAD_REF);
      const shared = registry.getModelByUri(modelUri);
      registry.unregisterModel(modelUri);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(registry.getModelByUri(modelUri)).toBe(shared);
      registry.unregisterModel(modelUri);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(registry.getModelByUri(modelUri)).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });

  it('retains the explicitly confirmed read limit on later disk changes', async () => {
    const registry = new TextModelRegistry();
    const totalSize = EDITOR_CONFIRM_FILE_BYTES + 1;
    fileMocks.readFile.mockImplementationOnce(async () => ({ success: true, data: { content: 'first', binary: false, truncated: false, totalSize } }));
    const uri = await registry.registerModel('project', 'workspace', '/ws', 'large.txt', 'plaintext', 'disk', HEAD_REF, EDITOR_HARD_MAX_FILE_BYTES);
    await registry.registerModel('project', 'workspace', '/ws', 'large.txt', 'plaintext', 'buffer');
    fileMocks.readFile.mockImplementationOnce(async (...args: unknown[]) => ({ success: true, data: {
      content: Number(args[3]) >= totalSize ? 'changed' : '', binary: false, truncated: Number(args[3]) < totalSize, totalSize,
    } }));
    await registry.invalidateModel(registry.toDiskUri(uri));
    expect(registry.getValue(uri)).toBe('changed');
    expect(registry.modelStatus.get(registry.toDiskUri(uri))).toBe('ready');
  });
  afterEach(() => { vi.useRealTimers(); });
  beforeEach(() => {
    rpcState.indexContent = 'base';
    rpcState.refContent = 'base';
    rpcState.indexError = null;
    rpcState.refError = null;
    fileMocks.readFile.mockClear();
    fileMocks.readExternalFile.mockClear();
  });

  // #5903:文件监听喂进来的是原生分隔符的绝对路径(Windows 上是 `\`),而模型的 filePath 是
  // 打开它的那条路给的拼法(聊天里的文件链接带来的是 `/`)。这一处比较是「这条变更是不是这个
  // 模型的文件」的唯一判定,拼法不归一就永远 hit=0,改了盘上的文件、面板一直是旧的。
  it('把同一个文件的两种分隔符拼法认作同一个文件(否则盘上的变更永远 invalidate 不到)', async () => {
    const registry = new TextModelRegistry();

    // 从聊天链接打开 —— 带来的是正斜杠拼法
    await registry.registerModel(
      'project',
      'workspace',
      EXTERNAL_MODEL_ROOT,
      'D:/gw/task-home/咕咕 Beta/pelican.svg',
      'xml',
      'disk'
    );

    // 文件监听报的是原生分隔符那份:必须命中同一个模型
    expect(
      registry.findDiskUris({
        workspaceId: 'workspace',
        filePath: 'D:\\gw\\task-home\\咕咕 Beta\\pelican.svg',
      })
    ).toHaveLength(1);

    // 反向控:**另一个**文件不能因为归一化被误判成同一个
    expect(
      registry.findDiskUris({
        workspaceId: 'workspace',
        filePath: 'D:\\gw\\task-home\\咕咕 Beta\\other.svg',
      })
    ).toHaveLength(0);

    // 反向控:工作区不同就不该命中
    expect(
      registry.findDiskUris({
        workspaceId: 'another-workspace',
        filePath: 'D:/gw/task-home/咕咕 Beta/pelican.svg',
      })
    ).toHaveLength(0);
  });

  it('reads a file outside the workspace through readExternalFile and serves it as text', async () => {
    const registry = new TextModelRegistry();

    const uri = await registry.registerModel(
      'project',
      'workspace',
      EXTERNAL_MODEL_ROOT,
      '/Users/me/plan.html',
      'html',
      'disk'
    );
    const diskUri = registry.toDiskUri(uri);

    expect(fileMocks.readExternalFile).toHaveBeenCalledWith(
      'project',
      'workspace',
      '/Users/me/plan.html',
      EDITOR_CONFIRM_FILE_BYTES
    );
    expect(fileMocks.readFile).not.toHaveBeenCalled();
    expect(registry.modelStatus.get(diskUri)).toBe('ready');
    expect(registry.getText(diskUri)).toBe('<h1>outside</h1>');
    // The trap #5585 was made of: getValue answers for buffers only, so a preview that
    // asks it about a read-only disk model gets null and draws「Empty file」.
    expect(registry.getValue(diskUri)).toBeNull();
  });

  // #5750 的判据:一个 493.7 KB 的 HTML(owner 真机上那个文件的大小)必须照常打开。
  // 旧代码这条读取不传上限,落到 `IFileSystem` 给 SSH 远程读盘设的 200 KB 默认值,
  // 于是 truncated=true、状态标成 too-large —— 源码和 HTML 预览一起没了。
  it('opens a half-megabyte file instead of calling it too large', async () => {
    const registry = new TextModelRegistry();

    const totalSize = 505_582;
    const content = 'x'.repeat(totalSize);
    // 按编辑器传下来的上限决定给正文还是给 too-large —— 与真实 FS 同一条约定:
    // 超限就不读,只回大小。
    fileMocks.readFile.mockImplementationOnce(async (..._args: unknown[]) => {
      const maxBytes = _args[3] as number | undefined;
      const overLimit = maxBytes === undefined || totalSize > maxBytes;
      return {
        success: true,
        data: {
          content: overLimit ? '' : content,
          binary: false,
          truncated: overLimit,
          totalSize,
        },
      };
    });

    const uri = await registry.registerModel(
      'project',
      'workspace',
      '/ws',
      'report.html',
      'html',
      'disk'
    );
    const diskUri = registry.toDiskUri(uri);

    expect(fileMocks.readFile).toHaveBeenCalledWith(
      'project',
      'workspace',
      'report.html',
      EDITOR_CONFIRM_FILE_BYTES
    );
    expect(registry.modelStatus.get(diskUri)).toBe('ready');
    expect(registry.getText(diskUri)).toHaveLength(totalSize);
  });

  // 同一个默认值造成的丢数据:文件在外部被写大之后重读,半截正文覆盖缓冲区,
  // 用户下一次保存就把 cut 之后的内容写没了。
  it('refuses to overwrite the buffer with a truncated re-read', async () => {
    const registry = new TextModelRegistry();

    const uri = await registry.registerModel(
      'project',
      'workspace',
      '/ws',
      'notes.md',
      'markdown',
      'disk'
    );
    const diskUri = registry.toDiskUri(uri);
    expect(registry.getText(diskUri)).toBe('in the workspace');

    fileMocks.readFile.mockImplementationOnce(async () => ({
      success: true,
      data: { content: '', binary: false, truncated: true, totalSize: 40_000_000 },
    }));
    await registry.invalidateModel(diskUri);

    expect(registry.modelStatus.get(diskUri)).toBe('too-large');
    expect(registry.modelTotalSizes.get(diskUri)).toBe(40_000_000);
    // ❌ 原文没有被那半截内容盖掉。
    expect(registry.getText(diskUri)).toBe('in the workspace');
  });

  // A write shows as emptied, then filled. Reads that come back out of order must not leave the buffer on the emptied one:
  // it reads as clean, and the next save writes it over the file.
  it('reads again after a change during a read, so an emptied file seen last is not what the buffer keeps', async () => {
    const registry = new TextModelRegistry();
    const uri = await registry.registerModel('project', 'workspace', '/ws', 'race.md', 'markdown', 'disk');
    await registry.registerModel('project', 'workspace', '/ws', 'race.md', 'markdown', 'buffer');
    const diskUri = registry.toDiskUri(uri);
    const read = (content: string) => ({ success: true, data: { content, binary: false, truncated: false, totalSize: content.length } });

    let finishEmptied = (_: ReturnType<typeof read>) => undefined as void;
    fileMocks.readFile.mockClear();
    fileMocks.readFile.mockImplementationOnce(() => new Promise((resolve) => { finishEmptied = resolve; }) as never);
    fileMocks.readFile.mockImplementation(async () => read('filled'));
    const emptied = registry.invalidateModel(diskUri);
    await vi.waitFor(() => expect(fileMocks.readFile).toHaveBeenCalledTimes(1));
    const filled = registry.invalidateModel(diskUri);
    // Out of order, as they were before: the newer read was asked for and the older is still out.
    finishEmptied(read(''));
    await Promise.all([emptied, filled]);

    expect(registry.getValue(uri)).toBe('filled');
    expect(registry.getDiskValue(uri)).toBe('filled');
    expect(registry.isDirty(uri)).toBe(false);
    fileMocks.readFile.mockReset();
    fileMocks.readFile.mockImplementation(async () => read('in the workspace'));
  });

  it('uses the queued disk change when the previous read rejects, even on immediate reopen', async () => {
    const registry = new TextModelRegistry();
    const inputs = ['project', 'workspace', '/ws', 'queued.md', 'markdown'] as const;
    fileMocks.readFile.mockResolvedValueOnce({
      success: true, data: { content: 'old', binary: false, truncated: false, totalSize: 3 },
    });
    const uri = await registry.registerModel(...inputs, 'disk');
    await registry.registerModel(...inputs, 'buffer');
    const disk = registry.toDiskUri(uri);
    let interrupt!: (error: Error) => void;
    let started!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    fileMocks.readFile.mockImplementationOnce(() => new Promise<never>((_, reject) => {
      interrupt = reject;
      started();
    }));

    const first = registry.invalidateModel(disk);
    await reading;
    const changed = registry.invalidateModel(disk);
    const resynced = registry.invalidateModel(disk);
    interrupt(new Error('read interrupted'));
    const results = await Promise.allSettled([first, changed, resynced]);

    expect(registry.getValue(uri)).toBe('in the workspace');
    expect(registry.getDiskValue(uri)).toBe('in the workspace');
    expect(results.every(result => result.status === 'fulfilled')).toBe(true);
    expect(fileMocks.readFile).toHaveBeenCalledTimes(3); // registration, interrupted, one coalesced read
    expect(registry.isDirty(uri)).toBe(false);
    registry.unregisterModel(uri);
    registry.unregisterModel(disk);
    await registry.registerModel(...inputs, 'disk');
    await registry.registerModel(...inputs, 'buffer');
    expect(registry.getValue(uri)).toBe('in the workspace');
    expect(fileMocks.readFile).toHaveBeenCalledTimes(3);
  });

  it('still rejects a disk refresh with no queued change instead of retrying on its own', async () => {
    const registry = new TextModelRegistry();
    const uri = await registry.registerModel('project', 'workspace', '/ws', 'alone.md', 'markdown', 'disk');
    const disk = registry.toDiskUri(uri);
    fileMocks.readFile.mockRejectedValueOnce(new Error('read interrupted'));
    await expect(registry.invalidateModel(disk)).rejects.toThrow('read interrupted');
    expect(fileMocks.readFile).toHaveBeenCalledTimes(2);
    await registry.invalidateModel(disk);
    expect(fileMocks.readFile).toHaveBeenCalledTimes(3);
  });

  it('reads once more when a file reads empty where it was not, and takes it only if it is still empty', async () => {
    const registry = new TextModelRegistry();
    const uri = await registry.registerModel('project', 'workspace', '/ws', 'empty.md', 'markdown', 'disk');
    await registry.registerModel('project', 'workspace', '/ws', 'empty.md', 'markdown', 'buffer');
    const diskUri = registry.toDiskUri(uri);
    const read = (content: string) => ({ success: true, data: { content, binary: false, truncated: false, totalSize: content.length } });

    fileMocks.readFile.mockClear();
    fileMocks.readFile.mockImplementationOnce(async () => read(''));
    fileMocks.readFile.mockImplementationOnce(async () => read('filled'));
    await registry.invalidateModel(diskUri);
    expect(fileMocks.readFile).toHaveBeenCalledTimes(2);
    expect(registry.getValue(uri)).toBe('filled');

    fileMocks.readFile.mockClear();
    fileMocks.readFile.mockImplementationOnce(async () => read(''));
    fileMocks.readFile.mockImplementationOnce(async () => read(''));
    await registry.invalidateModel(diskUri);
    expect(fileMocks.readFile).toHaveBeenCalledTimes(2);
    expect(registry.getValue(uri)).toBe('');
    expect(registry.isDirty(uri)).toBe(false);
  });

  // #5763 的判据:体积上限是「默认不替你打开」,不是一堵墙。同一个文件按确认门槛读被拒,
  // 按硬顶再读一次就该真的读进来 —— 第二次**不许**被 dedup 缓存喂回第一次那个「太大」。
  it('re-reads the same file when asked for a bigger limit', async () => {
    const registry = new TextModelRegistry();

    const totalSize = 26_214_525;
    const content = 'x'.repeat(1000);
    // 用 Once 排队,❌ 不装持久实现 —— 那会漏给后面的用例,而 beforeEach 只做 mockClear。
    const byLimit = async (..._args: unknown[]) => {
      const maxBytes = _args[3] as number;
      const overLimit = totalSize > maxBytes;
      return {
        success: true,
        data: { content: overLimit ? '' : content, binary: false, truncated: overLimit, totalSize },
      };
    };
    fileMocks.readFile.mockImplementationOnce(byLimit).mockImplementationOnce(byLimit);

    const uri = await registry.registerModel(
      'project', 'workspace', '/ws', 'huge.html', 'html', 'disk'
    );
    const diskUri = registry.toDiskUri(uri);
    expect(fileMocks.readFile).toHaveBeenLastCalledWith(
      'project', 'workspace', 'huge.html', EDITOR_CONFIRM_FILE_BYTES
    );
    expect(registry.modelStatus.get(diskUri)).toBe('too-large');
    expect(registry.modelTotalSizes.get(diskUri)).toBe(totalSize);

    // 「仍然打开」:同一条注册路径,只是把这一次的上限抬到硬顶。
    await registry.registerModel(
      'project', 'workspace', '/ws', 'huge.html', 'html', 'disk', undefined,
      EDITOR_HARD_MAX_FILE_BYTES
    );
    expect(fileMocks.readFile).toHaveBeenLastCalledWith(
      'project', 'workspace', 'huge.html', EDITOR_HARD_MAX_FILE_BYTES
    );
    expect(registry.modelStatus.get(diskUri)).toBe('ready');
    expect(registry.getText(diskUri)).toHaveLength(1000);
  });

  it.each([STAGED_REF, HEAD_REF])('shows a read error rather than an empty diff for %j', async ref => {
    const registry = new TextModelRegistry();
    const uri = buildModelUri('workspace:workspace', 'file.ts');
    if (ref.kind === 'staged') rpcState.indexError = 'permission denied';
    else rpcState.refError = 'transport failed';
    await expect(registry.registerModel('project', 'workspace', 'workspace:workspace', 'file.ts', 'typescript', 'git', ref)).rejects.toThrow();
    expect(registry.modelStatus.get(registry.toGitUri(uri, ref))).toBe('error');
    expect(registry.getModelByUri(registry.toGitUri(uri, ref))).toBeUndefined();
  });

  it('keeps a failed git refresh in error state and recovers on the next successful refresh', async () => {
    const registry = new TextModelRegistry();
    const uri = await registry.registerModel('project', 'workspace', 'workspace:workspace', 'file.ts', 'typescript', 'git', HEAD_REF);
    const gitUri = registry.toGitUri(uri, HEAD_REF);
    rpcState.refError = 'connection failed';
    await expect(registry.invalidateModel(gitUri)).rejects.toThrow();
    expect(registry.modelStatus.get(gitUri)).toBe('error');
    expect(registry.getModelByUri(gitUri)?.getValue()).toBe('base');
    rpcState.refError = null;
    rpcState.refContent = null;
    await registry.invalidateModel(gitUri);
    expect(registry.modelStatus.get(gitUri)).toBe('ready');
    expect(registry.getModelByUri(gitUri)?.getValue()).toBe('');
  });

  it('clears a staged git model when the index no longer contains the file', async () => {
    const registry = new TextModelRegistry();

    const projectId = 'project';
    const workspaceId = 'workspace';
    const root = `workspace:${workspaceId}`;
    const filePath = 'file.ts';
    const language = 'typescript';

    rpcState.indexContent = 'new file contents';
    const uri = await registry.registerModel(
      projectId,
      workspaceId,
      root,
      filePath,
      language,
      'git',
      STAGED_REF
    );
    const stagedUri = registry.toGitUri(uri, STAGED_REF);

    expect(registry.getModelByUri(stagedUri)?.getValue()).toBe('new file contents');

    rpcState.indexContent = null;
    await registry.invalidateModel(stagedUri);

    expect(registry.getModelByUri(stagedUri)?.getValue()).toBe('');
  });

  it('clears a non-staged git model when the ref no longer contains the file', async () => {
    const registry = new TextModelRegistry();

    const projectId = 'project';
    const workspaceId = 'workspace';
    const root = `workspace:${workspaceId}`;
    const filePath = 'file.ts';
    const language = 'typescript';

    rpcState.refContent = 'head file contents';
    const uri = await registry.registerModel(
      projectId,
      workspaceId,
      root,
      filePath,
      language,
      'git',
      HEAD_REF
    );
    const headUri = registry.toGitUri(uri, HEAD_REF);

    expect(registry.getModelByUri(headUri)?.getValue()).toBe('head file contents');

    rpcState.refContent = null;
    await registry.invalidateModel(headUri);

    expect(registry.getModelByUri(headUri)?.getValue()).toBe('');
  });

  // #6264:盘上的文件变了、编辑器里没有没存的修改 —— 缓冲区跟着换成新正文,只动变了的那一段。
  it('reloads an unchanged buffer from disk with a minimal edit', async () => {
    const registry = new TextModelRegistry();
    fileMocks.readFile.mockImplementationOnce(async () => ({
      success: true,
      data: { content: 'line one\nline two\n', binary: false, truncated: false, totalSize: 18 },
    }));
    const uri = await registry.registerModel('project', 'workspace', '/ws', 'a.txt', 'plaintext', 'disk');
    await registry.registerModel('project', 'workspace', '/ws', 'a.txt', 'plaintext', 'buffer');
    fileMocks.readFile.mockImplementationOnce(async () => ({
      success: true,
      data: { content: 'line one\nline 2\n', binary: false, truncated: false, totalSize: 16 },
    }));
    await registry.invalidateModel(registry.toDiskUri(uri));
    expect(registry.getValue(uri)).toBe('line one\nline 2\n');
    expect(registry.isDirty(uri)).toBe(false);
  });

  // 预览(HTML / markdown / SVG / CSV)只按 bufferVersions 重画:盘上换了正文,版本号必须跟着动,不然预览停在旧正文上。
  it('bumps the buffer version when a disk change lands in the buffer, so previews redraw', async () => {
    const registry = new TextModelRegistry();
    fileMocks.readFile.mockImplementationOnce(async () => ({
      success: true,
      data: { content: '<h1>ONE</h1>\n', binary: false, truncated: false, totalSize: 13 },
    }));
    const uri = await registry.registerModel('project', 'workspace', '/ws', 'page.html', 'html', 'disk');
    await registry.registerModel('project', 'workspace', '/ws', 'page.html', 'html', 'buffer');
    const before = registry.bufferVersions.get(uri) ?? 0;
    fileMocks.readFile.mockImplementationOnce(async () => ({
      success: true,
      data: { content: '<h1>TWO</h1>\n', binary: false, truncated: false, totalSize: 13 },
    }));
    await registry.invalidateModel(registry.toDiskUri(uri));
    expect(registry.getValue(uri)).toBe('<h1>TWO</h1>\n');
    expect(registry.bufferVersions.get(uri) ?? 0).toBeGreaterThan(before);
    expect(registry.isDirty(uri)).toBe(false);
  });

  // #6264:文件在盘上被删掉 —— 页签据此标「已删除」(正文留着);再读到就不再标。
  it('marks a buffer as deleted on disk when the file is gone, and clears it when it comes back', async () => {
    const registry = new TextModelRegistry();
    const uri = await registry.registerModel('project', 'workspace', '/ws', 'gone.md', 'markdown', 'disk');
    const diskUri = registry.toDiskUri(uri);

    fileMocks.readFile.mockImplementationOnce(async () => ({ success: false, error: { type: 'fs_error', message: 'ENOENT' } }) as never);
    fileMocks.fileExists.mockImplementationOnce(async () => ({ success: true, data: { exists: false, isDirectory: false } }));
    await registry.invalidateModel(diskUri);
    expect(registry.deletedOnDisk.has(uri)).toBe(true);

    await registry.invalidateModel(diskUri);
    expect(registry.deletedOnDisk.has(uri)).toBe(false);
  });

  // 读失败但文件还在(权限、一时没应答):❌ 标成已删除。
  it('does not call a file deleted when the read fails but the file still exists', async () => {
    const registry = new TextModelRegistry();
    const uri = await registry.registerModel('project', 'workspace', '/ws', 'locked.md', 'markdown', 'disk');
    fileMocks.readFile.mockImplementationOnce(async () => ({ success: false, error: { type: 'fs_error', message: 'EACCES' } }) as never);
    await registry.invalidateModel(registry.toDiskUri(uri));
    expect(registry.deletedOnDisk.has(uri)).toBe(false);
  });

  // 摩擦单 F91(S23 L6-29):看板 App 和编辑器同开 TODO.md,编辑器里有没存的字时看板写了盘 —— 以前只能二选一,
  // Keep mine 把看板刚拖的卡退了回去。现在盘上的改动并进缓冲区,两边都留,缓冲区仍是没存,⌘S 写下并好的。
  const disk = (content: string) => ({ success: true, data: { content, binary: false, truncated: false, totalSize: content.length } });
  const openDirty = async (name: string, onDisk: string, mine: string) => {
    const registry = new TextModelRegistry();
    fileMocks.readFile.mockImplementationOnce(async () => disk(onDisk));
    const uri = await registry.registerModel('project', 'workspace', '/ws', name, 'markdown', 'disk');
    await registry.registerModel('project', 'workspace', '/ws', name, 'markdown', 'buffer');
    const model = registry.getModelByUri(uri)!;
    model.edit({ from: 0, to: model.doc.length, insert: mine });
    expect(registry.isDirty(uri)).toBe(true);
    return { registry, uri };
  };

  it('keeps edits made during a pending save dirty and does not lose them on reload', async () => {
    fileMocks.clearBuffer.mockClear();
    const { registry, uri } = await openDirty('pending.md', 'original\n', 'saved\n');
    let complete!: (value: unknown) => void;
    fileMocks.writeFile.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const saving = registry.saveFileToDisk(uri);
    await vi.waitFor(() => expect(complete).toBeDefined());
    const model = registry.getModelByUri(uri)!;
    model.edit({ from: model.doc.length, insert: 'still unsaved\n' });
    complete({ success: true, data: { success: true, bytesWritten: 6 } });
    expect(await saving).toBe('saved\n');
    expect(registry.getDiskValue(uri)).toBe('saved\n');
    expect(registry.isDirty(uri)).toBe(true);
    expect(fileMocks.clearBuffer).not.toHaveBeenCalled();
    fileMocks.readFile.mockImplementationOnce(async () => disk('saved\n'));
    await registry.invalidateModel(registry.toDiskUri(uri));
    expect(registry.getValue(uri)).toBe('saved\nstill unsaved\n');
    expect(registry.isDirty(uri)).toBe(true);
  });

  it('a CRLF file stays CRLF through an edit, a disk merge and the save', async () => {
    const registry = new TextModelRegistry();
    fileMocks.readFile.mockImplementationOnce(async () => disk('a\r\nb\r\n'));
    const uri = await registry.registerModel('project', 'workspace', '/ws', 'crlf.txt', 'plaintext', 'disk');
    await registry.registerModel('project', 'workspace', '/ws', 'crlf.txt', 'plaintext', 'buffer');
    const model = registry.getModelByUri(uri)!;
    // Document coordinates: one character per line break.
    model.edit({ from: 1, insert: 'X' });
    expect(registry.getValue(uri)).toBe('aX\r\nb\r\n');
    expect(registry.isDirty(uri)).toBe(true);
    fileMocks.readFile.mockImplementationOnce(async () => disk('a\r\nb\r\nc\r\n'));
    await registry.invalidateModel(registry.toDiskUri(uri));
    expect(registry.getValue(uri)).toBe('aX\r\nb\r\nc\r\n');
    expect(await registry.saveFileToDisk(uri)).toBe('aX\r\nb\r\nc\r\n');
    expect(registry.isDirty(uri)).toBe(false);
  });

  it('serializes repeated saves while allowing another file to save independently', async () => {
    fileMocks.writeFile.mockClear();
    const { registry, uri } = await openDirty('ordered.md', 'original\n', 'first\n');
    let complete!: (value: unknown) => void;
    fileMocks.writeFile.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const first = registry.saveFileToDisk(uri);
    await vi.waitFor(() => expect(complete).toBeDefined());
    registry.getModelByUri(uri)!.edit({ from: 0, to: registry.getModelByUri(uri)!.doc.length, insert: 'second\n' });
    const second = registry.saveFileToDisk(uri);
    const other = await registry.registerModel('project', 'workspace', '/ws', 'other.md', 'markdown', 'disk');
    await registry.registerModel('project', 'workspace', '/ws', 'other.md', 'markdown', 'buffer');
    expect(await registry.saveFileToDisk(other)).toBe('in the workspace');
    const whileFirstPending = fileMocks.writeFile.mock.calls.filter(call => call[2] === 'ordered.md');
    complete({ success: true, data: { success: true, bytesWritten: 6 } });
    await first;
    expect(await second).toBe('second\n');
    expect(whileFirstPending).toHaveLength(1);
    expect(registry.getDiskValue(uri)).toBe('second\n');
    expect(registry.isDirty(uri)).toBe(false);
  });

  it('waits for a pending save before reading a disk change', async () => {
    const { registry, uri } = await openDirty('watched.md', 'original\n', 'first\n');
    let complete!: (value: unknown) => void;
    fileMocks.writeFile.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const saving = registry.saveFileToDisk(uri);
    await vi.waitFor(() => expect(complete).toBeDefined());
    registry.getModelByUri(uri)!.edit({ from: registry.getModelByUri(uri)!.doc.length, insert: 'later\n' });
    fileMocks.readFile.mockClear();
    fileMocks.readFile.mockImplementationOnce(async () => disk('first\n'));
    const reading = registry.invalidateModel(registry.toDiskUri(uri));
    const readsDuringWrite = fileMocks.readFile.mock.calls.length;
    complete({ success: true, data: { success: true, bytesWritten: 6 } });
    await saving;
    await reading;
    expect(readsDuringWrite).toBe(0);
    expect(registry.getValue(uri)).toBe('first\nlater\n');
    expect(registry.isDirty(uri)).toBe(true);
  });

  it('persists pending recovery edits before closing the last buffer view', async () => {
    fileMocks.saveBuffer.mockClear();
    const { registry, uri } = await openDirty('closing.md', 'old\n', 'last edit\n');
    registry.unregisterModel(uri);
    await vi.waitFor(() => expect(fileMocks.saveBuffer).toHaveBeenCalledWith('project', 'workspace', 'closing.md', 'last edit\n', 'old\n'));
    expect(registry.isDirty(uri)).toBe(true);
  });

  it('keeps edits for recovery while the person goes on typing, one write at a time', async () => {
    vi.useFakeTimers();
    fileMocks.saveBuffer.mockClear();
    const { registry, uri } = await openDirty('typing.md', 'old\n', '');
    const model = registry.getModelByUri(uri)!;
    const type = async (times: number) => { for (let i = 0; i < times; i += 1) { model.edit({ from: model.doc.length, insert: 'x' }); await vi.advanceTimersByTimeAsync(100); } };
    await type(12);
    expect(fileMocks.saveBuffer).toHaveBeenCalledTimes(2);
    let finish!: () => void;
    fileMocks.saveBuffer.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await type(20);
    expect(fileMocks.saveBuffer).toHaveBeenCalledTimes(3);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(fileMocks.saveBuffer).toHaveBeenLastCalledWith('project', 'workspace', 'typing.md', 'x'.repeat(32), 'old\n');
  });

  describe('text kept from before the app was closed', () => {
    const open = async (name: string, onDisk: string, kept: { content: string; base: string | null }) => {
      vi.useFakeTimers();
      fileMocks.saveBuffer.mockClear();
      fileMocks.clearBuffer.mockClear();
      fileMocks.listBuffers.mockResolvedValueOnce([{ filePath: 'another.md', content: 'not this', base: '' }, { filePath: name, ...kept }]);
      fileMocks.readFile.mockImplementationOnce(async () => disk(onDisk));
      const registry = new TextModelRegistry();
      const uri = await registry.registerModel('project', 'workspace', '/ws', name, 'markdown', 'disk');
      await Promise.all([0, 1].map(() => registry.registerModel('project', 'workspace', '/ws', name, 'markdown', 'buffer')));
      return { registry, uri };
    };

    it('is there again as unsaved edits, and saved it is written', async () => {
      const { registry, uri } = await open('again.md', 'one\n', { content: 'typed one\n', base: 'one\n' });
      expect([registry.getValue(uri), registry.getDiskValue(uri), registry.isDirty(uri)]).toEqual(['typed one\n', 'one\n', true]);
      expect(await registry.saveFileToDisk(uri)).toBe('typed one\n');
      expect(fileMocks.clearBuffer).toHaveBeenCalledWith('project', 'workspace', 'again.md');
    });

    it('stands beside what someone else changed in the file meanwhile, and is kept anew against that', async () => {
      const { registry, uri } = await open('changed.md', 'one\r\ntwo\r\nthree, theirs\r\n', { content: 'typed one\r\ntwo\r\nthree\r\n', base: 'one\r\ntwo\r\nthree\r\n' });
      const both = 'typed one\r\ntwo\r\nthree, theirs\r\n';
      expect([registry.getValue(uri), registry.isDirty(uri)]).toEqual([both, true]);
      await vi.advanceTimersByTimeAsync(600);
      expect(fileMocks.saveBuffer).toHaveBeenLastCalledWith('project', 'workspace', 'changed.md', both, 'one\r\ntwo\r\nthree, theirs\r\n');
    });

    it.each([['put back', 'one\n'], ['kept without what it was typed against', null]])('is still kept after the file was only looked at: %s', async (_name, base) => {
      const { registry, uri } = await open('looked-at.md', 'one\n', { content: 'typed one\n', base });
      if (base === null) expect([registry.getValue(uri), registry.isDirty(uri)]).toEqual(['one\n', false]);
      registry.unregisterModel(uri);
      registry.unregisterModel(uri);
      await vi.advanceTimersByTimeAsync(600);
      expect(fileMocks.clearBuffer).not.toHaveBeenCalled();
    });

    it('is cleared once the file says the same', async () => {
      const { registry, uri } = await open('same.md', 'typed one\n', { content: 'typed one\n', base: 'one\n' });
      expect(registry.isDirty(uri)).toBe(false);
      await vi.advanceTimersByTimeAsync(600);
      expect(fileMocks.clearBuffer).toHaveBeenCalledWith('project', 'workspace', 'same.md');
    });
  });

  it('keeps recovery writes ordered behind an older in-flight autosave', async () => {
    vi.useFakeTimers();
    fileMocks.saveBuffer.mockClear();
    const { registry, uri } = await openDirty('recovery.md', 'old\n', 'first edit\n');
    let finish!: () => void;
    fileMocks.saveBuffer.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(finish).toBeDefined();
    const model = registry.getModelByUri(uri)!;
    model.edit({ from: 0, to: model.doc.length, insert: 'latest edit\n' });
    registry.unregisterModel(uri);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(fileMocks.saveBuffer).toHaveBeenLastCalledWith('project', 'workspace', 'recovery.md', 'latest edit\n', 'old\n');
  });

  it('clears an older recovery write only after it completes and the disk save is acknowledged', async () => {
    vi.useFakeTimers();
    fileMocks.saveBuffer.mockClear();
    fileMocks.clearBuffer.mockClear();
    const { registry, uri } = await openDirty('recovery-clear.md', 'old\n', 'saved\n');
    let finish!: () => void;
    fileMocks.saveBuffer.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(finish).toBeDefined();
    const saving = registry.saveFileToDisk(uri);
    await vi.advanceTimersByTimeAsync(0);
    const clearsBeforeRecoveryFinished = fileMocks.clearBuffer.mock.calls.length;
    finish();
    expect(await saving).toBe('saved\n');
    expect(clearsBeforeRecoveryFinished).toBe(0);
    expect(fileMocks.clearBuffer).toHaveBeenCalledWith('project', 'workspace', 'recovery-clear.md');
    expect(registry.isDirty(uri)).toBe(false);
  });

  it('keeps edits after a failed write and lets a later save proceed', async () => {
    const { registry, uri } = await openDirty('retry-save.md', 'old\n', 'new\n');
    fileMocks.writeFile.mockImplementationOnce(async () => ({ success: false, error: { type: 'fs_error', message: 'disk full' } }));
    expect(await registry.saveFileToDisk(uri)).toBeNull();
    expect(registry.getDiskValue(uri)).toBe('old\n');
    expect(registry.getValue(uri)).toBe('new\n');
    expect(registry.isDirty(uri)).toBe(true);
    expect(await registry.saveFileToDisk(uri)).toBe('new\n');
    expect(registry.isDirty(uri)).toBe(false);
  });

  it('keeps edits made while clearing the recovery copy for a completed save', async () => {
    fileMocks.saveBuffer.mockClear();
    const { registry, uri } = await openDirty('late-edit.md', 'old\n', 'saved\n');
    let finish!: () => void;
    fileMocks.clearBuffer.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const saving = registry.saveFileToDisk(uri);
    await vi.waitFor(() => expect(finish).toBeDefined());
    const model = registry.getModelByUri(uri)!;
    model.edit({ from: model.doc.length, insert: 'new edit\n' });
    finish();
    expect(await saving).toBe('saved\n');
    expect(registry.getDiskValue(uri)).toBe('saved\n');
    expect(registry.isDirty(uri)).toBe(true);
    expect(fileMocks.saveBuffer).toHaveBeenLastCalledWith('project', 'workspace', 'late-edit.md', 'saved\nnew edit\n', 'saved\n');
  });

  it('a disk reload is not an undo step: undo takes back only your own edit', async () => {
    const registry = new TextModelRegistry();
    fileMocks.readFile.mockImplementationOnce(async () => disk('one\n'));
    const uri = await registry.registerModel('project', 'workspace', '/ws', 'undo.txt', 'plaintext', 'disk');
    await registry.registerModel('project', 'workspace', '/ws', 'undo.txt', 'plaintext', 'buffer');
    const model = registry.getModelByUri(uri)!;
    model.edit({ from: 0, insert: '> ' }, { userEvent: 'input.type' });
    fileMocks.readFile.mockImplementationOnce(async () => disk('one\ntwo\n'));
    await registry.invalidateModel(registry.toDiskUri(uri));
    expect(registry.getValue(uri)).toBe('> one\ntwo\n');
    expect(model.undo()).toBe(true);
    expect(registry.getValue(uri)).toBe('one\ntwo\n');
    expect(registry.isDirty(uri)).toBe(false);
    expect(model.canUndo).toBe(false);
  });

  it('merges a disk change into unsaved edits: both kept, no choice to make, still unsaved', async () => {
    const { registry, uri } = await openDirty('TODO.md', '## 待办\n- [ ] a\n- [ ] b\n## 进行中\n', '## 待办\n- [ ] a (mine)\n- [ ] b\n## 进行中\n');
    // The board moved b to 进行中 on disk.
    fileMocks.readFile.mockImplementationOnce(async () => disk('## 待办\n- [ ] a\n## 进行中\n- [ ] b\n'));
    await registry.invalidateModel(registry.toDiskUri(uri));
    expect(registry.getValue(uri)).toBe('## 待办\n- [ ] a (mine)\n## 进行中\n- [ ] b\n');
    expect(registry.isDirty(uri)).toBe(true);
    expect(registry.getDiskValue(uri)).toBe('## 待办\n- [ ] a\n## 进行中\n- [ ] b\n');

    // ⌘S writes the merged text, and it is saved.
    expect(await registry.saveFileToDisk(uri)).toBe('## 待办\n- [ ] a (mine)\n## 进行中\n- [ ] b\n');
    expect(fileMocks.writeFile).toHaveBeenLastCalledWith('project', 'workspace', 'TODO.md', '## 待办\n- [ ] a (mine)\n## 进行中\n- [ ] b\n');
    expect(registry.isDirty(uri)).toBe(false);
  });

  it('where both changed the same text, both are there — not a letter of either lost', async () => {
    const { registry, uri } = await openDirty('n.md', 'title: x\n', 'title: mine\n');
    fileMocks.readFile.mockImplementationOnce(async () => disk('title: yours\n'));
    await registry.invalidateModel(registry.toDiskUri(uri));
    const merged = registry.getValue(uri)!;
    expect(merged).toContain('mine');
    expect(merged).toContain('yours');
    expect(merged).not.toContain('x');
  });

  it('a disk change that is the unsaved edit itself leaves nothing unsaved (and nothing doubled)', async () => {
    const { registry, uri } = await openDirty('s.md', 'a\n', 'a\nb\n');
    fileMocks.readFile.mockImplementationOnce(async () => disk('a\nb\n'));
    await registry.invalidateModel(registry.toDiskUri(uri));
    expect(registry.getValue(uri)).toBe('a\nb\n');
    expect(registry.isDirty(uri)).toBe(false);
  });

  // #6264:别的机器上的写入带着版本标记,盘上那份在读过之后被改过就拒(code: conflict)——重读一次,那边的改动
  // 并进你的缓冲区,再写下并好的:你按的那一下 ⌘S。❌ 当成普通失败吞掉,❌ 覆盖那边的。
  it('a write refused as stale re-reads the disk, merges it in, and writes the merged text', async () => {
    const { registry, uri } = await openDirty('c.txt', 'one\ntwo\n', 'one (mine)\ntwo\n');
    fileMocks.writeFile.mockImplementationOnce(async () => ({ success: false, error: { type: 'fs_error', message: 'changed', code: 'conflict' } }));
    fileMocks.readFile.mockImplementationOnce(async () => disk('one\ntwo (theirs)\n'));
    expect(await registry.saveFileToDisk(uri)).toBe('one (mine)\ntwo (theirs)\n');
    expect(fileMocks.writeFile).toHaveBeenLastCalledWith('project', 'workspace', 'c.txt', 'one (mine)\ntwo (theirs)\n');
    expect(registry.isDirty(uri)).toBe(false);
  });

  it.each(['unreadable', 'truncated', 'binary'])('does not retry a conflicting save when the current disk is %s', async kind => {
    const { registry, uri } = await openDirty('conflict.md', 'old\n', 'mine\n');
    fileMocks.writeFile.mockClear();
    fileMocks.writeFile.mockImplementationOnce(async () => ({ success: false, error: { type: 'fs_error', message: 'changed', code: 'conflict' } }));
    fileMocks.readFile.mockImplementationOnce(async () => kind === 'unreadable'
      ? { success: false, error: { type: 'fs_error', message: 'unreadable' } } as never
      : { success: true, data: { content: '', binary: kind === 'binary', truncated: kind === 'truncated', totalSize: 40_000_000 } });
    expect(await registry.saveFileToDisk(uri)).toBeNull();
    expect(fileMocks.writeFile).toHaveBeenCalledTimes(1);
    expect(registry.getValue(uri)).toBe('mine\n');
    expect(registry.isDirty(uri)).toBe(true);
  });
});
