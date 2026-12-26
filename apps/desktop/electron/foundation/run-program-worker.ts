import { parentPort, workerData } from 'node:worker_threads';
// Relative `.ts` paths: tests start this file with node as it is, where package names do not resolve.
import { killTreeNow } from '../../../../packages/session-core/src/exec/owned-child.ts';
import { execInProcessGroup } from '../../../../packages/session-core/src/exec/process-group.ts';
import type { ProgramJob, ProgramReply } from './run-program';

const port = parentPort;
if (!port) throw new Error('run-program: must run inside a worker thread');
const job = workerData as ProgramJob;
const [PID, CLOSING] = [0, 1];
const shared = new Int32Array(job.shared);
const setPid = (pid: number) => { Atomics.store(shared, PID, pid); Atomics.notify(shared, PID); };
const reply = (message: ProgramReply) => port.postMessage(message);

const cancel = new AbortController();
port.on('message', () => cancel.abort());
void execInProcessGroup(job.command, job.args, {
  ...job.options,
  signal: cancel.signal,
  onStderr: job.streamStderr ? (stderr) => reply({ stderr }) : undefined,
  // The app may have begun to quit while Windows was still creating the process: it found no pid then.
  onSpawn: (pid) => {
    setPid(pid);
    if (Atomics.load(shared, CLOSING)) killTreeNow(pid);
  },
}).then(
  (result) => reply({ result }),
  // Only an error's message crosses threads by itself; callers also read its exit code, output and timeout mark.
  (error: Error) => reply({ failure: { message: error.message, fields: { ...error } } }),
).finally(() => {
  setPid(-1);
  port.close();
});
