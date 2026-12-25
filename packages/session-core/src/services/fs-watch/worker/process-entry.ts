import { initProcessLogging } from '@gugu/session-shared/logger/node';
import { withValidation } from '@gugu/session-wire/api';
import {
  serveWorkerProcess,
  workerValidatePolicy,
  type ProcessRuntimePort,
} from '@gugu/session-wire/util/process-runtime';
import { fsWatchContract } from '../api';
import { observeFseventsd } from '../impl/fsevents-daemon';
import { createFsWatchController } from '../impl/controller';

export type RunFsWatchWorkerProcessOptions = {
  env?: NodeJS.ProcessEnv;
  port?: ProcessRuntimePort;
  exit?: (code: number) => void;
};

export function runFsWatchWorkerProcess(options: RunFsWatchWorkerProcessOptions = {}): void {
  const env = options.env ?? process.env;
  const logger = initProcessLogging({ name: 'fs-watch-runtime', env });

  void serveWorkerProcess(
    (scope) =>
      withValidation(
        fsWatchContract,
        createFsWatchController({
          scope: scope.child('fs-watch-runtime'),
          observeExit: process.platform === 'darwin' ? observeFseventsd(env.GUGU_FS_WATCH_NATIVE) : undefined,
          onError: (context, error) => logger.warn(context, { error }),
        }),
        workerValidatePolicy(env)
      ),
    { port: options.port, exit: options.exit, logger, failOnCleanupError: true }
  );
}
