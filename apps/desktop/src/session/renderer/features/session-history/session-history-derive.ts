// 会话历史面板(restore-import-panel)渲染时算的纯推导:只拿值、只返回值,不碰 hook / state / store。
import type { MachineChoice } from '@renderer/features/remote-hosts/machine-choice';
import { importDeviceState } from '@renderer/features/session-import/import-device';
import type { HistoryEntry, HistorySection } from './history-sections';
import type { useHistoryBulk } from './use-history-bulk';
import type { useSessionHistoryDirectories } from './use-session-history';

type DirectoryState = ReturnType<typeof useSessionHistoryDirectories>['byMachine'][string];
type HistoryBulk = ReturnType<typeof useHistoryBulk>;

/** 搜索词像一个 session id 前缀时(不含空格、够长)才按「id 命中」高亮那一条;短词只是普通关键词。 */
const SESSION_ID_QUERY_MIN = 6;

export function baseName(path: string): string {
  const segments = path.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? path;
}

/** 搜索词是不是某条会话的 session id(或 conversation id)的前缀:是就把那条当作「搜到的就是它」。 */
function matchesSessionId(row: HistoryEntry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q.length < SESSION_ID_QUERY_MIN || /\s/.test(q)) return false;
  return [row.providerSessionId, row.gugu?.sessionId].some((id) => !!id && id.toLowerCase().startsWith(q));
}

export function reachableMachines(
  inView: readonly MachineChoice[],
  choices: readonly MachineChoice[]
): { reachable: string[]; unreachable: string[] } {
  const reachable = inView.filter((choice) => importDeviceState(choice.id, choices).blocked === null).map((choice) => choice.id);
  const unreachable = inView.filter((choice) => !reachable.includes(choice.id)).map((choice) => choice.id);
  return { reachable, unreachable };
}

export function sectionsSpanMachines(sections: readonly HistorySection[]): boolean {
  return new Set(sections.flatMap((section) => [...section.members.map((member) => member.machine), ...section.offlineMachines])).size > 1;
}

export function findIdHit(
  sections: readonly HistorySection[],
  query: string,
  /** Machines whose drawn page is the previous filters': their rows are not found. */
  stale: ReadonlySet<string>
): { idHit: HistoryEntry | null; idHitSection: string | null } {
  const idHit = query.trim()
    ? (sections.flatMap((section) => [...section.preview, ...section.offline])
        .find((row) => !stale.has(row.machine) && matchesSessionId(row, query)) ?? null)
    : null;
  const idHitSection = idHit
    ? (sections.find((section) => section.preview.includes(idHit) || section.offline.includes(idHit))?.key ?? null)
    : null;
  return { idHit, idHitSection };
}

export const sessionCount = (section: HistorySection) => section.onlineCount + section.offline.length;

export function countHiddenBySection(bulk: Pick<HistoryBulk, 'hidden'>): Map<string, { active: number; archived: number }> {
  const hiddenBySection = new Map<string, { active: number; archived: number }>();
  for (const row of bulk.hidden.values()) {
    const counts = hiddenBySection.get(row.sectionKey) ?? { active: 0, archived: 0 };
    // 导入不藏行,只有删除类动作藏。
    if (row.status !== 'not-imported') counts[row.status] += 1;
    hiddenBySection.set(row.sectionKey, counts);
  }
  return hiddenBySection;
}

export function directoryPageStatus(states: readonly DirectoryState[]): {
  isLoading: boolean;
  isIndexing: boolean;
  loaded: number;
  hasMore: boolean;
} {
  const isLoading = states.some((state) => !state || state.isLoading);
  const isIndexing = states.some((state) => state?.isIndexing);
  const loaded = Math.max(0, ...states.map((state) => state?.page?.rows.length ?? 0));
  const hasMore = states.some((state) => !!state?.page && state.page.rows.length < state.page.matched);
  return { isLoading, isIndexing, loaded, hasMore };
}

export function activeCursor(
  rows: readonly HistoryEntry[],
  activeKey: string | null,
  idHit: HistoryEntry | null
): { active: HistoryEntry | null; activeIndex: number; highlightedKey: string | null } {
  // What Enter acts on is one of the drawn rows: a picked or found key that is not among them is not followed.
  const picked = rows.find((row) => row.key === activeKey);
  const found = rows.find((row) => row.key === idHit?.key);
  const active = picked ?? found ?? rows[0] ?? null;
  const activeIndex = active ? rows.indexOf(active) : -1;
  const highlightedKey = picked?.key ?? found?.key ?? null;
  return { active, activeIndex, highlightedKey };
}

export function countSectionLabels(sections: readonly HistorySection[]): Map<string, number> {
  const labelCounts = new Map<string, number>();
  for (const section of sections) if (section.path) labelCounts.set(section.label, (labelCounts.get(section.label) ?? 0) + 1);
  return labelCounts;
}

export function indexingProgress(states: readonly DirectoryState[]): {
  indexing: DirectoryState[];
  progress: Array<NonNullable<DirectoryState['progress']>> | null;
} {
  const indexing = states.filter((state) => state?.isIndexing);
  // 只读了缓存的那台还没扫盘,手里的数不是进度:那就先不报数。
  const progress = indexing.every((state) => state.progress) ? indexing.map((state) => state.progress!) : null;
  return { indexing, progress };
}
