import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { replica, useReplica, useReplicas, type Reading } from '@/lib/replica';
import type { AttachProjectFolderError, ProjectFolder } from '@shared/core/projects/project-folders';
import { projectFoldersChangedChannel, projectGroupBindingChangedChannel } from '@shared/core/projects/projectEvents';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { onMachineEvent, rpc } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';

/**
 * 项目首页的文件夹卡与输入框的文件夹选择器共用的数据(product spec「项目首页」,#7341)。
 * 项目首页读一次、往下传:❌ 两处各读一遍。
 *
 * 一个项目可以在几台机器上各有一个本地项目(绑在同一个项目群上,#7341 第二步):这里把它们的文件夹汇总成一份。
 * 每个本地项目的文件夹由它所在的那台机器回答(rpc 按 projectId 自动路由,lib/ipc.ts)。
 * 那台机器此刻答不上(离线)时,用账号上记着的那份(#113)、标离线 —— 机器离线时它的文件夹照样列在项目里(product spec)。
 */

/**
 * 卡片上的一个文件夹:多两格 —— 「那台机器此刻答不上,这是账号上记着的」,与它在哪台机器上(`deviceId`,null = 这台电脑)。
 * 机器在读的那一刻按「是哪台答的 / 账号上那份是哪台记的」盖上,用的地方都读它(机器标签、设备范围、在哪台上开工),
 * ❌ 再拿 folder.projectId 去反查 —— 同一个本地项目 id 可能先后登记在两条设备行下(同一台机器重新登记)。
 */
export type ShownFolder = ProjectFolder & {
  offline: boolean;
  deviceId: string | null;
  stale?: boolean;
  placeholder?: true;
};

/** 每个项目(按代表那一行的 id)「新会话从哪个文件夹开工」:切走再回来还在;没选过 = 代表行的根目录。 */
const folderChoice = new Map<string, string>();
/** 在项目选择器里点中某个文件夹:新任务就从它开工(之后项目块读的是同一份选择)。 */
export function rememberFolderChoice(rowId: string, workspaceId: string): void {
  folderChoice.set(rowId, workspaceId);
}

/** 刚挂上的文件夹(这一页里标「刚挂上」、排在最前)。 */
const freshFolders = new Map<string, string>();

/** 一台机器这么久还没答(掉线了、连接还没断开):先列账号上记着的、标离线。 */
export const UNANSWERED_AFTER_MS = 3000;

/** 一个项目最多挂多少个文件夹(含根目录,各台机器合计;owner 2026-10-27:再多就奇怪了)。 */
export const MAX_PROJECT_FOLDERS = 20;

/** 账号上记着的这个本地项目的文件夹(本机的项目 / 还没读到过账号上的那份 = null)。 */
function accountFolders(projectId: string): ProjectFolder[] | null {
  const machine = machineRegistry.machineOf(projectId);
  return machine ? remoteHostsStore.accountFolders(machine, projectId) : null;
}

/** 账号上那份这一端上一次没读到(列着的是更早读到的):卡上标「上次的」。 */
function accountUnread(projectId: string): boolean {
  const machine = machineRegistry.machineOf(projectId);
  return machine ? remoteHostsStore.accountUnread(machine) : false;
}

/** 账号上那份比这一端经连接读到的新(见 RemoteHostsStore.accountIsNewer);本机的项目 = false。 */
function accountIsNewer(projectId: string): boolean {
  const machine = machineRegistry.machineOf(projectId);
  return machine ? remoteHostsStore.accountIsNewer(machine) : false;
}

function chosenFolderOf(rowId: string, folders: readonly ShownFolder[] | null): ShownFolder | null {
  const real = folders?.filter((folder) => !folder.placeholder) ?? [];
  if (real.length === 0) return null;
  const chosen = folderChoice.get(rowId);
  const picked = real.find((folder) => folder.workspaceId === chosen);
  if (picked) return picked;
  // The row's own machine not answered yet: nothing is chosen (❌ "the first root that arrived").
  if (folders?.some((folder) => folder.placeholder && folder.projectId === rowId)) return null;
  return (
    real.find((folder) => folder.kind === 'root' && folder.projectId === rowId) ??
    real.find((folder) => folder.kind === 'root') ??
    real[0]
  );
}

export type AttachResult =
  | { ok: true; folder: ProjectFolder }
  | { ok: false; error: AttachProjectFolderError | { type: 'rpc-failed'; message: string } };

export type ProjectFoldersState = {
  folders: ShownFolder[] | null;
  /** 一台都读不到、账号上也没有:卡片如实说读不到(原因进日志),❌ 拿根目录冒充全部。 */
  loadError: boolean;
  /** 这一行里还没答过的本地项目(那台机器的文件夹还不知道,❌ 当成没有)。 */
  unanswered: readonly string[];
  chosen: ShownFolder | null;
  /** 刚挂上的那一个(workspaceId)。 */
  fresh: string | undefined;
  choose: (workspaceId: string) => void;
  reload: () => void;
  /** 挂到这个项目在某台机器上的那个本地项目(projectId)下。 */
  attach: (projectId: string, path: string) => Promise<AttachResult>;
  detach: (folder: ProjectFolder) => Promise<boolean>;
};

/** One local project's folders, drawn in member order, ❌ in the order machines answer (cards went 3 → 6 and reordered). */
export const projectFolders = replica({
  name: 'projectFolders',
  scope: 'account',
  networkMode: 'always',
  read: async (_owner, projectId: string): Promise<ProjectFolder[]> => {
    const result = await rpc.projects.listProjectFolders(projectId);
    if (!result.success) throw new Error(result.error.message ?? `listing the folders of ${projectId} failed`, { cause: result.error });
    return result.data;
  },
  fresh: Infinity,
  watch: {
    group: (projectId) => machineRegistry.machineOf(projectId) ?? null,
    start: (_owner, projectId) => {
      const machine = machineRegistry.machineOf(projectId) ?? null;
      const offs = [
        onMachineEvent(machine, projectFoldersChangedChannel, ({ projectId: changed }) => { void projectFolders.refresh(changed); }),
        onMachineEvent(machine, projectGroupBindingChangedChannel, () => { void projectFolders.refresh(); }),
      ];
      return () => offs.forEach((off) => off());
    },
  },
});

/** How many folders each member machine showed last, kept so the first open draws every paper at once. */
export const projectFolderLayout = replica({
  name: 'projectFolderLayout',
  scope: 'account',
  read: async (_owner, _rowId: string, _members: string): Promise<(number | null)[]> => {
    throw new Error('a folder layout is written as folders settle, never read');
  },
  fresh: Infinity,
  persist: { maxBytes: 320, maxEntries: 8 },
});

function membersHash(memberIds: readonly string[]): string {
  let hash = 0x811c9dc5;
  for (const char of memberIds.join('\u0000')) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return hash.toString(16);
}

function projectFolderConnectionKey(members: readonly string[]): string {
  // 读的是 mobx 里的设备行 —— 项目首页是 observer,那一份变了这里才重算。
  return JSON.stringify(members.map((projectId) => {
    const deviceId = machineRegistry.machineOf(projectId);
    return [deviceId, deviceId ? remoteHostsStore.connectionState(deviceId) === 'connected' : true,
      accountFolders(projectId)?.length ?? null, accountIsNewer(projectId), accountUnread(projectId)];
  }));
}

function useFolderReadDeadline(
  rowId: string, membersKey: string, asked: number, readings: readonly Reading<ProjectFolder[]>[], setLate: (late: boolean) => void,
): void {
  // A machine silent past the deadline is drawn without; counted from when a read starts, ❌ from the mount.
  const inFlight = readings.map((entry) => entry.state === 'unknown' || (entry.state === 'value' && entry.stale)).join();
  useEffect(() => {
    setLate(false);
    if (!membersKey) return;
    const deadline = setTimeout(() => setLate(true), UNANSWERED_AFTER_MS);
    return () => clearTimeout(deadline);
  }, [rowId, membersKey, asked, inFlight, setLate]);
}

function projectFolderPanelState(
  members: readonly string[], readings: readonly Reading<ProjectFolder[]>[], layout: Reading<(number | null)[]>, late: boolean,
) {
  const lists = members.map((projectId, index) => memberFolders(projectId, readings[index]!, layout, index, late));
  const waiting = lists.some((list) => list === 'waiting');
  const known = lists.filter((list): list is ShownFolder[] => Array.isArray(list));
  // An empty answer belongs to the connection that gave it: a waking machine's "none" is not the new connection's answer.
  const unanswered = late ? [] : members.filter((_id, index) => {
    const reading = readings[index]!;
    return reading.state === 'unknown' || (reading.state === 'value' && reading.stale && !reading.error && reading.value.length === 0);
  });
  const merged = known.flat();
  const folders = members.length > 0 && (waiting || known.length === 0 || (merged.length === 0 && unanswered.length > 0)) ? null : merged;
  const loadError = members.length > 0 && !waiting && known.length === 0 && lists.every((list) => list === 'nothing');

  return { folders, loadError, unanswered };
}

function useTrackNewFolder(
  rowId: string, members: readonly string[], readings: readonly Reading<ProjectFolder[]>[],
  layout: Reading<(number | null)[]>, layoutArgs: [string, string], setFresh: (id: string) => void,
): void {
  // A folder new in a member's answer (attached elsewhere, by an agent, undone) is the fresh one.
  const answered = readings.map((reading) => (reading.state === 'value' ? reading.value : null));
  const seen = useRef<{ rowId: string; members: Map<string, ProjectFolder[] | null> } | null>(null);
  useEffect(() => {
    const before = seen.current?.rowId === rowId ? seen.current.members : null;
    seen.current = { rowId, members: new Map(members.map((id, index) => [id, answered[index]!])) };
    // Each machine that answered gives its count; one that has not keeps its old count (❌ blocking the others' write).
    if (answered.some((list) => list !== null)) {
      const stored = layout.state === 'value' ? layout.value : null;
      const counts = answered.map((list, index) => (list ? list.length : stored?.[index] ?? null));
      if (!stored || stored.join() !== counts.join()) projectFolderLayout.set(layoutArgs, counts);
    }
    if (!before) return;
    const added = answered.flatMap((list, index) => {
      const previous = before.get(members[index]!);
      if (!list || !previous) return [];
      const had = new Set(previous.map((folder) => folder.workspaceId));
      return list.filter((folder) => !had.has(folder.workspaceId));
    });
    const newest = added.sort((a, b) => (b.attachedAt ?? '').localeCompare(a.attachedAt ?? ''))[0];
    if (newest) {
      freshFolders.set(rowId, newest.workspaceId);
      setFresh(newest.workspaceId);
    }
  });
}

function useProjectFolderActions(rowId: string, members: readonly string[], setFresh: (id: string | undefined) => void) {
  const attach = useCallback(
    async (projectId: string, path: string): Promise<AttachResult> => {
      try {
        const result = await rpc.projects.attachProjectFolder(projectId, path);
        if (!result.success) return { ok: false, error: result.error };
        freshFolders.set(rowId, result.data.workspaceId);
        setFresh(result.data.workspaceId);
        // Every member is read again; only the machine that attached it is waited for (❌ one out of reach holds the toast).
        for (const id of members) if (id !== projectId) void projectFolders.refresh(id);
        await projectFolders.refresh(projectId);
        return { ok: true, folder: result.data };
      } catch (error) {
        return { ok: false, error: { type: 'rpc-failed', message: error instanceof Error ? error.message : String(error) } };
      }
    },
    [rowId, members, setFresh]
  );

  const detach = useCallback(
    async (folder: ProjectFolder): Promise<boolean> => {
      const result = await rpc.projects.detachProjectFolder(folder.projectId, folder.workspaceId);
      if (!result.success) throw new Error(result.error.message, { cause: result.error });
      if (freshFolders.get(rowId) === folder.workspaceId) {
        freshFolders.delete(rowId);
        setFresh(undefined);
      }
      if (folderChoice.get(rowId) === folder.workspaceId) folderChoice.delete(rowId);
      for (const id of members) if (id !== folder.projectId) void projectFolders.refresh(id);
      await projectFolders.refresh(folder.projectId);
      return true;
    },
    [rowId, members, setFresh]
  );

  return { attach, detach };
}

/**
 * @param rowId 代表这个项目的那一行(侧栏那一行)的本地项目 id
 * @param memberIds 这个项目在各台机器上的本地项目(含 rowId;没合并就只有它)
 */
export function useProjectFolders(rowId: string, memberIds: readonly string[] = [rowId]): ProjectFoldersState {
  const membersKey = memberIds.join('\u0000');
  const members = useMemo(() => membersKey ? [...new Set(membersKey.split('\u0000'))] : [], [membersKey]);
  const readings = useReplicas(projectFolders, members.map((id) => [id] as [string]));
  const layoutArgs: [string, string] = [rowId, membersHash(members)];
  const layout = useReplica(projectFolderLayout, layoutArgs, { read: false });
  const [fresh, setFresh] = useState<string | undefined>(() => freshFolders.get(rowId));
  const [late, setLate] = useState(false);
  const [asked, setAsked] = useState(0);
  const askAgain = useCallback((ids: readonly string[]) => {
    setAsked((n) => n + 1);
    for (const id of ids) void projectFolders.refresh(id);
  }, []);

  const connectionKey = projectFolderConnectionKey(members);
  const firstConnection = useRef(connectionKey);
  useEffect(() => {
    if (firstConnection.current === connectionKey) return;
    firstConnection.current = connectionKey;
    askAgain(members);
  }, [connectionKey, members, askAgain]);

  useFolderReadDeadline(rowId, membersKey, asked, readings, setLate);

  // 换了项目:「刚挂上」跟着换成那个项目的(❌ 把上一个项目的那张带过来)。
  useEffect(() => setFresh(freshFolders.get(rowId)), [rowId]);

  const { folders, loadError, unanswered } = projectFolderPanelState(members, readings, layout, late);

  useTrackNewFolder(rowId, members, readings, layout, layoutArgs, setFresh);

  // The choice lives in the module: it outlives a remount.
  const [, setChoice] = useState(0);
  const choose = useCallback(
    (workspaceId: string) => {
      folderChoice.set(rowId, workspaceId);
      setChoice((n) => n + 1);
    },
    [rowId]
  );

  const { attach, detach } = useProjectFolderActions(rowId, members, setFresh);

  return {
    folders,
    loadError,
    unanswered,
    chosen: chosenFolderOf(rowId, folders),
    fresh,
    choose,
    reload: () => askAgain(members),
    attach,
    detach,
  };
}

/** One machine's part: its answer, else the account's record (marked offline), else the last run's count as placeholders. */
function memberFolders(
  projectId: string,
  reading: Reading<ProjectFolder[]>,
  layout: Reading<(number | null)[]>,
  index: number,
  late: boolean,
): ShownFolder[] | 'waiting' | 'nothing' {
  const deviceId = machineRegistry.machineOf(projectId) ?? null;
  const live = (list: ProjectFolder[]) => list.map((folder): ShownFolder => ({ ...folder, offline: false, deviceId }));
  // Marked offline only once the machine is known not to answer, ❌ "offline" before.
  const recordedAs = (offline: boolean) => accountFolders(projectId)?.map((folder): ShownFolder => ({
    ...folder, offline, deviceId, ...(accountUnread(projectId) ? { stale: true as const } : {}),
  })) ?? null;
  const recorded = recordedAs(true);
  if (reading.state === 'value' && !reading.error && !(reading.stale && late)) return live(reading.value);
  if (reading.state === 'value') return lastAnswerFolders(projectId, reading.value, deviceId, recorded);
  if (reading.state === 'error') return recorded ?? 'nothing';
  const waitingOnRecord = recordedAs(late);
  if (waitingOnRecord) return waitingOnRecord;
  const count = layoutCount(layout, index);
  if (typeof count === 'number' && !late) return placeholderFolders(projectId, count, deviceId);
  return late ? 'nothing' : 'waiting';
}

/** A machine's last answer, marked offline; the account's record instead when that one is newer. */
function lastAnswerFolders(projectId: string, value: ProjectFolder[], deviceId: string | null, recorded: ShownFolder[] | null): ShownFolder[] {
  const last = value.map((folder): ShownFolder => ({ ...folder, offline: true, deviceId }));
  return accountIsNewer(projectId) ? recorded ?? last : last;
}

function layoutCount(layout: Reading<(number | null)[]>, index: number) {
  return layout.state === 'value' ? layout.value[index] : null;
}

function placeholderFolders(projectId: string, count: number, deviceId: string | null): ShownFolder[] {
  return Array.from({ length: count }, (_, n): ShownFolder => ({
    workspaceId: `pending:${projectId}:${n}`, projectId, kind: n === 0 ? 'root' : 'attached', path: '' as ProjectFolder['path'],
    branch: null, sessionIds: [], attachedAt: null, offline: false, deviceId, placeholder: true,
  }));
}
