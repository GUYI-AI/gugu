import { type CodexTaskSelection, scanCodexTasks, verifyCodexTaskFiles } from './codex-task-source';
import type { CodexTaskSourceRow } from '@shared/core/session-import/codex-tasks';

process.once('disconnect', () => process.exit(0));
process.once('message', (request: { sourceRoot: string; selection?: CodexTaskSelection; verify?: CodexTaskSourceRow[] }) => {
  void (request.verify ? verifyCodexTaskFiles(request.sourceRoot, request.verify).then(() => ({ verified: true })) : scanCodexTasks(request.sourceRoot, request.selection)).then(
    result => process.send?.(result, () => process.disconnect()),
    () => process.exit(1),
  );
});
