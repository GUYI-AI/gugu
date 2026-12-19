import { fileOpenersFor, type FileOpenerCandidate } from '@shared/extensions/file-openers';
import { opensInEditor } from '@renderer/features/sessions/file-view/file-view-kinds';
import { fetchInstalledApps, LOCAL_HOST } from './installed-apps';

/**
 * `candidate`: the App that opens it without asking — the one a link's place is told to.
 */
export type SessionOpener = { tabKind: string; candidate?: FileOpenerCandidate } | { preview: true };

/**
 * Who opens a session's file (真源 §2.4, 主人 09-29 — 打开方式和操作系统一个道理): nobody claims it — the file preview;
 * else the App a tap opens, the most specific claim first — or `app`, the one the person picked in 「打开方式 ›」.
 */
export async function pickSessionOpener(filePath: string, app?: string): Promise<SessionOpener> {
  const installed = await fetchInstalledApps(LOCAL_HOST);
  const candidates = fileOpenersFor(filePath, installed.manifests, 'session').filter((one) =>
    installed.isEnabled(one.extensionId) && (one.suffix !== '*' || opensInEditor(filePath))
  );
  const candidate = app === undefined ? candidates[0] : candidates.find((one) => one.tabKind === app);
  if (app !== undefined && !candidate) throw new Error(`${app} does not open ${filePath}`);
  return candidate ? { tabKind: candidate.tabKind, candidate } : { preview: true };
}
