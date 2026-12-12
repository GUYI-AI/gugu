import { initProcessLogging } from '../index';

const mode = process.argv[2];
const late = mode === 'late';
let logger = late ? undefined : initProcessLogging({ name: 'parent-disconnect-test' });

function finish(): void {
  logger ??= initProcessLogging({ name: 'parent-disconnect-test' });
  if (mode !== 'backlog') {
    // Both warnings must survive normal shutdown when the parent stays connected.
    logger.warn('first shutdown warning');
    logger.warn('second shutdown warning');
  }
  process.exit(0);
}

process.once('disconnect', finish);
process.once('message', () => {
  if (mode !== 'backlog') return finish();
  // Keep writing while the parent disconnects with unread warnings in its pipe.
  const padding = 'x'.repeat(16 * 1024);
  for (let i = 0; i < 256; i++) logger!.warn('warning queued before disconnect', { padding });
});
process.send?.('ready');
