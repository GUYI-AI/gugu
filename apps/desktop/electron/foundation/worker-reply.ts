// Forcing process.exit() during the IPC callback can block Node joining a V8 compiler thread waiting for GC.
export function disconnectWorker(error?: Error | null) {
  if (error) process.exitCode = 1;
  if (process.connected) process.disconnect();
}

export function sendWorkerReply(reply: object) {
  process.send?.(reply, disconnectWorker);
}
