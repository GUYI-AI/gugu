import { scanCodexTasks, verifyCodexTaskFiles } from './codex-task-source';
import type { CodexTaskRequest } from './codex-task-process';

process.once('disconnect', () => process.exit(0));
process.once('message', (request: CodexTaskRequest) => {
  void (request.verify ? verifyCodexTaskFiles(request.sourceRoot, request.verify, undefined, request.originalRoot) : scanCodexTasks(request.sourceRoot, request.selection)).then(
    result => process.send?.(result, () => process.disconnect()),
    () => process.exit(1),
  );
});
