import { disconnectWorker, sendWorkerReply } from '../../../../foundation/worker-reply';
import { scanCodexTasks, verifyCodexTaskFiles } from './codex-task-source';
import type { CodexTaskRequest } from './codex-task-process';

process.once('message', (request: CodexTaskRequest) => {
  void (request.verify ? verifyCodexTaskFiles(request.sourceRoot, request.verify, undefined, request.check) : scanCodexTasks(request.sourceRoot, request.selection)).then(
    sendWorkerReply, disconnectWorker,
  );
});
