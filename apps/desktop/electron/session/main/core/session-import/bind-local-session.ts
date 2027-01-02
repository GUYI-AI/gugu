import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { KeyedMutex } from '@gugu/session-core/lib';
import { NEW_SESSION_PERMISSION_MODE } from '@gugu/session-core/acp';
import { createLocalProject } from '@main/core/projects/operations/create-local-project';
import { ensureRepositoryWorkspace } from '@main/core/projects/operations/ensure-repository-workspace';
import { getLocalProjectByPath } from '@main/core/projects/operations/getProjects';
import { openProject } from '@main/core/projects/operations/openProject';
import { sessionService } from '@main/core/sessions/session-service';
import { log } from '@main/lib/logger';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import {
  LOCAL_SESSION_ENGINE_PROVIDER,
  type ImportLocalSessionParams,
  type ImportLocalSessionResult,
  type LocalSessionEngine,
  type LocalSessionPreview,
} from '@shared/core/session-import/session-import';
import { importError, type ImportErrorCode } from '@shared/core/session-import/import-error-code';
import { buildWorkspaceConfigFromPreset } from '@shared/core/workspaces/build-workspace-config-from-preset';
import { clearProviderSessionMissing } from '../sessions/mark-provider-session-missing';
import { setProviderSessionId } from '../sessions/set-session-id';
import type { CodexTaskSourceRow } from '@shared/core/session-import/codex-tasks';
import type { SelectedRollout } from './codex-task-source';
import { externalSessionFilter, nativeRecordId } from './external-sessions';
import { codexImportIdentities, commitCodexImport } from './codex-import-identity';
import { projectFailureCode } from './project-failure-reason';

// @@@sessionpage 导入本机已有会话 (spec session-page-import)。
//
// 绑定保留引擎原会话 ID；Codex 的历史在绑定前就已复制到托管目录。
// 两个引擎的恢复机制不同，这里的 id 分配也就不同：
//   · claude 的 CLI 用会话页的 conversation.id 当会话号（`--resume <conversation.id>`），
//     所以 conversation.id 直接取原会话的 UUID；
//   · codex 声明了 `sessions.resumeNeedsProviderId`(续跑只认原生 id),用 conversation.sessionId
//     （`codex resume <sessionId>`），conversation.id 照常随机。
// 见 core/sessions/resolve-agent-session-command.ts。
//
// 会话跑在**原会话的工作目录**，不另开 worktree（repo-root preset）—— 换个目录 resume，
// 原会话里那些文件路径就全指错地方了。

/** claude 的 CLI 拿 conversation.id 当会话号，所以导入时直接用原会话 id 建 conversation。 */
function sessionIdFor(engine: LocalSessionEngine, providerSessionId: string): string {
  return engine === 'claude-code' ? providerSessionId : randomUUID();
}

/**
 * 导入失败抛带码的错：message 只带 `<码>:<名字>`（界面按码说人话，见 `sessionImport.error.*`），
 * 完整目录和内部类型写日志，❌ 拼进 message —— 它会原样出现在用户界面里。
 */
function importFailure(code: ImportErrorCode, name: string, context: Record<string, unknown>): Error {
  log.warn(`[session-import] import failed: ${code}`, context);
  return importError(code, name);
}

/**
 * 把项目挂载进 projectManager，并确认真的挂上了。
 *
 * 建任务查的是 projectManager 这个**内存注册表**，不是数据库 —— 库里有项目行 ≠ 能建任务。
 * 而挂载只发生在「新建项目」那条分支里，且那里 openProject 的返回值没人看；
 * 复用已存在项目的分支则根本不挂。两条路都会留下「库里有、注册表里没有」的项目，
 * 建任务时报成 project-not-found —— 一个指向错误方向的报错（项目明明在）。
 * 更糟的是重试：第二次会走「这个目录已经是项目了」的复用分支，同样不挂 → 永久失败。
 * 所以这里对**两条路**都显式挂一次并检查结果。
 */
async function mountImportProject<T extends { id: string; path: string }>(project: T): Promise<T> {
  const opened = await openProject(project.id);
  if (!opened.success) {
    const message = 'message' in opened.error ? opened.error.message : undefined;
    throw importFailure(projectFailureCode({ type: opened.error.type, message }), basename(project.path) || project.path, {
      directory: project.path,
      type: opened.error.type,
      message,
    });
  }
  return project;
}

/**
 * 找/建这条会话的落点项目。
 *
 * 关键是**会话必须在它原来的目录里跑起来**：claude 按「会话所在目录」定位会话
 * （`~/.claude/projects/<转义 cwd>`），归一化到仓库根会让 `--resume` 直接找不到原会话。
 * 所以只有当这个目录本身就是仓库根时才走常规建法（顺带拿到分支/更改能力）；
 * 其余情况（非 git 目录、或仓库的子目录）一律按原目录建，宁可少一点 git 能力，
 * 也不能把会话恢复到另一个目录里去。
 */
async function resolveImportProject(workingDirectory: string) {
  const existing = await getLocalProjectByPath(workingDirectory);
  if (existing) return await mountImportProject(existing);

  // 这个目录自己就是仓库根 → 照常建 git 项目（拿得到分支/更改这些能力）。
  // 否则（非 git 目录，或仓库的子目录）→ 就按这个目录本身建，不做仓库根归一化。
  const isRepositoryRoot = existsSync(join(workingDirectory, '.git'));
  const created = await createLocalProject({
    path: workingDirectory,
    name: basename(workingDirectory) || workingDirectory,
    allowNonGit: true,
    reuseExisting: true,
    exactPath: !isRepositoryRoot,
    automatic: true,
  });
  if (!created.success) {
    const message = 'message' in created.error ? created.error.message : undefined;
    throw importFailure(projectFailureCode({ type: created.error.type, message }), basename(workingDirectory) || workingDirectory, {
      directory: workingDirectory,
      type: created.error.type,
      message,
    });
  }
  return await mountImportProject(created.data);
}

// The database-owning host claims one native session at a time; other native sessions stay independent.
const importClaims = new KeyedMutex();

type PreparedCodexImport = { row: CodexTaskSourceRow; files: SelectedRollout[]; signal: AbortSignal; automatic: boolean;
  /** The copy could not be brought up to this revision yet, so the revision is not claimed. */
  behind?: boolean };

/** Called under the import claim lock. Recheck ownership before any reattachment or journal update. */
async function reuseCodexBinding({ row, files, signal, automatic, behind }: PreparedCodexImport) {
  const claim = (await codexImportIdentities([row], signal, { verify: false })).get(row);
  signal.throwIfAborted();
  if (!claim) return null;
  if (claim.blocked) throw importError('codex-import-history-conflict', basename(row.relativePath));
  if (claim.currentState === 'unknown') throw importError('codex-import-index-unreadable');
  if (!claim.sourcePresent) throw importError('codex-import-source-changed');
  const { sessionId, projectId, currentId } = claim;
  // A route fork owns its current thread. Only an explicit import can reattach a verified original.
  if (claim.currentState === 'missing') {
    if (automatic || !(await setProviderSessionId(sessionId, row.id, currentId)).success) {
      throw importError('codex-import-source-changed');
    }
  }
  await clearProviderSessionMissing(sessionId, claim.currentState === 'present' ? currentId! : row.id);
  if (!behind) await commitCodexImport(row, sessionId, files);
  return { projectId, sessionId };
}

/** Host-only binding after a source reader has validated the native metadata. Never accepts an RPC preview. */
export async function bindLocalSession(
  params: ImportLocalSessionParams,
  preview: Pick<LocalSessionPreview, 'providerSessionId' | 'title' | 'cwd' | 'titleFromMessage'>,
  prepared?: PreparedCodexImport,
): Promise<ImportLocalSessionResult> {
  const providerSessionId = preview.providerSessionId.trim();
  if (!providerSessionId) {
    throw importFailure('session-no-id', '', { engine: params.engine, filePath: params.filePath });
  }
  const workingDirectory = preview.cwd?.trim();
  if (!workingDirectory) {
    throw importFailure('session-no-cwd', '', { engine: params.engine, filePath: params.filePath });
  }

  const provider = LOCAL_SESSION_ENGINE_PROVIDER[params.engine];
  // 终端腿 `--resume`、聊天腿 `session/load`,续的都是同一个 provider 会话 id(见 switch-session-runtime)。
  const runtime = params.sessionView === 'code' ? 'pty' : 'acp';

  return importClaims.runExclusive(JSON.stringify([provider, providerSessionId]), async () => {
    if (params.engine === 'codex') {
      if (!prepared || prepared.row.id !== providerSessionId) throw importError('codex-import-source-changed');
      const existing = await reuseCodexBinding(prepared);
      if (existing) return { ...existing, workingDirectory, alreadyImported: true };
    }
    // A stale batch can still refer to an archived session or a previous native id.
    const bound = await db.select({ id: sessions.id, projectId: sessions.projectId, provider: sessions.provider,
      providerSessionId: sessions.providerSessionId, nativeId: nativeRecordId }).from(sessions).where(eq(sessions.provider, provider));
    const owner = bound.find(row => !externalSessionFilter([row], [])(params.engine, providerSessionId));
    if (owner) return { sessionId: owner.id, projectId: owner.projectId, workingDirectory, alreadyImported: true };

    const project = await resolveImportProject(workingDirectory);

    const repositoryWorkspaceId = project.repositoryWorkspaceId ?? ensureRepositoryWorkspace(project);

    const sessionId = sessionIdFor(params.engine, providerSessionId);
    const title = preview.title.trim() || params.title.trim() || '导入的会话';

    const created = await sessionService.createSession({
      projectId: project.id,
      sessionConfig: {
        version: '1',
        name: title,
        initialSession: {
          id: sessionId,
          provider,
          // The engine's own title is the name the person knows this session by.
          title: preview.titleFromMessage ? undefined : title,
          // 导入保留原 ID，第一次启动就 resume。
          // Claude's record is found by its id under a config root; the imported file names the root it is in. (A Codex
          // record's place is stored when Codex reports it, `session-record-location.ts`.)
          origin: { kind: 'import', providerSessionId,
            ...(preview.titleFromMessage && { importNamingExcerpt: title }), ...(params.engine === 'claude-code' ? { recordPath: params.filePath } : {}) },
          type: runtime,
          // 档位显式写进记录:缺席时终端腿会退回「不加旗标」= harness 自己挑档(#7366)。与新建缺省同一个答案。
          permissionMode: NEW_SESSION_PERMISSION_MODE,
        },
      },
      workspaceConfig: buildWorkspaceConfigFromPreset('repo-root', { repositoryWorkspaceId }),
      ...(params.birthGroup && { birthGroup: params.birthGroup }),
    });
    if (!created.success) {
      // ❌ 别在这里再写一次「导入失败：」——界面已经带了这个前缀，重复一遍只是噪音。
      throw importFailure('session-create-failed', '', { engine: params.engine, type: created.error.type });
    }

    if (prepared) await commitCodexImport(prepared.row, sessionId, prepared.files);
    return {
      projectId: project.id,
      sessionId,
      workingDirectory: project.path,
      alreadyImported: false,
    };
  });
}
