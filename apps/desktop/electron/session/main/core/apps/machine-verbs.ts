import type { MachineVerb, PlaceVerb } from '@shared/extensions/bridge-protocol';
import { folderOf, isWorkspace, placeOf, fileRefOf } from '@shared/extensions/app-runtime-protocol';
import { listAppData, readAppData, writeAppData } from '@main/core/apps/app-data';
import { appDataRoot } from '@main/core/apps/apps-root';
import { appProgramRegistry } from '@main/core/apps/app-programs';
import type { HandedFile } from '@main/core/apps/working-copy-files';

/**
 * The verbs that follow the machine of a page's session (`BRIDGE_VERBS` rows with `machine`), as THIS machine does them:
 * its data folder, its program. One implementation each, called by this machine's bridge for its own pages and by
 * `answerAppCall` for a page on another of the person's machines — whose call is then this machine's, made for that session.
 */
/** Who the call is from: the session of the page, or the agent working it (owner 10-14), as its own tool call would be. */
type MachineCallFrom = { sessionId?: string } | { agent: string; agentSession?: string };

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const invalid = (message: string) => Object.assign(new Error(message), { code: 'invalid' });

/** A page on another machine has no page here: only the App it is of counts (no file was handed to it here). */
const pageOf = (appId: string) => ({ pageId: -1, extensionId: appId, handed: null });

export const machineVerbs = {
  sessionsIndex: async (_appId, args) => (await import('./app-sessions')).indexSessionsForApp(args),
  sessionsRead: async (_appId, args) => (await import('./app-sessions')).readSessionForApp(args),
  readData: async (appId, args) => readAppData(appDataRoot(appId), text(args.path)),
  listData: async (appId, args) => listAppData(appDataRoot(appId), text(args.path) || '.'),
  writeData: async (appId, args) => {
    if (typeof args.content !== 'string') throw invalid('content must be a string');
    writeAppData(appDataRoot(appId), text(args.path), args.content);
    return undefined;
  },
  callProgram: async (appId, args, from) => {
    if (typeof args.name !== 'string') throw invalid('name must be a string');
    const server = typeof args.server === 'string' ? args.server : undefined;
    const toolArgs = args.arguments;
    // Only name, arguments and server are read from the page; the program's `_meta` is the host's.
    return appProgramRegistry.callFromPage(appId, {
      ...(server !== undefined ? { server } : {}),
      name: args.name,
      ...(toolArgs && typeof toolArgs === 'object' && !Array.isArray(toolArgs) ? { arguments: toolArgs as Record<string, unknown> } : {}),
      from,
    });
  },
  // A working copy's files (`machine: 'place'`), for a page whose working copy is on this machine.
  filesList: async (appId, args) => {
    const place = placeOf(args.place);
    if (!isWorkspace(place)) throw invalid('A chat\'s files are listed where the page is');
    const { listAppFolder } = await import('./working-copy-files');
    return listAppFolder(appId, place, folderOf(args.folder), null);
  },
  filesRead: async (_appId, args, _from, handed) => {
    const ref = fileRefOf(args.ref);
    if (!isWorkspace(ref)) throw invalid('A chat\'s file is opened whole: files.open');
    const { readWorkingCopy } = await import('./working-copy-files');
    return readWorkingCopy(ref, 'id' in ref ? ref.id : ref.name, Number(args.offset) || 0, Number(args.length) || 0, handed);
  },
  // A working copy's writes: what this machine's own pages call, for the page elsewhere that named it.
  filesCreate: async (appId, args) => (await import('./app-files')).createAppFile(pageOf(appId), args as never),
  filesRename: async (appId, args) => (await import('./app-files')).renameAppFile(pageOf(appId), args as never),
  filesMkdir: async (appId, args) => (await import('./app-files')).makeAppFolder(pageOf(appId), args),
  filesMove: async (appId, args) => (await import('./app-files')).moveAppFile(pageOf(appId), args),
  filesRemove: async (appId, args) => (await import('./app-files')).removeAppFile(pageOf(appId), args),
  filesDraft: async (_appId, args) => {
    const ref = fileRefOf(args.ref);
    if (!isWorkspace(ref) || !('id' in ref)) throw invalid('A draft is of a working copy\'s file, by its path');
    const { draftCall, draftHere } = await import('./app-files');
    return draftHere(ref as never, draftCall(args));
  },
  // The capability was judged where the page is; a write carries no handed file, so nothing outside the working copy.
  filesWriteChunk: async (_appId, args) => {
    const place = placeOf(args.place);
    if (!isWorkspace(place)) throw invalid('A chat\'s file is uploaded whole: files.upload');
    return (await import('./working-copy-files')).writeWorkingCopyChunk(place, args as never);
  },
} satisfies Record<MachineVerb | PlaceVerb, (appId: string, args: Record<string, unknown>, from: MachineCallFrom, handed: HandedFile) => Promise<unknown>>;
