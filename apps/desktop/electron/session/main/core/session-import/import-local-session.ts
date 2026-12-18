import type { ImportLocalSessionParams, ImportLocalSessionResult } from '@shared/core/session-import/session-import';
import { bindLocalSession } from './bind-local-session';
import { importCodexSession } from './codex-tasks';
import { getLocalSessionSource } from './host-source';

export async function importLocalSession(
  params: ImportLocalSessionParams
): Promise<ImportLocalSessionResult> {
  // 渲染层传来的 filePath 不可信，也可能来自上一轮缓存、文件早被删了。
  // 走宿主的解析器复核一遍：它同时把路径钉在允许的扫描目录内，并给出原件里的权威 sessionId/cwd。
  const preview = await getLocalSessionSource().preview({
    filePath: params.filePath,
    engine: params.engine,
  });

  return params.engine === 'codex' ? importCodexSession(params, preview) : bindLocalSession(params, preview);
}
