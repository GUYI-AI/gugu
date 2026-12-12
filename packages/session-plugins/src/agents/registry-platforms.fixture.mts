import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
import { workerData } from 'node:worker_threads';

// The native watcher selects a binary for the active OS. Descriptors don't use it.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@parcel/watcher') {
      return { url: 'data:text/javascript,export default {}', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

// Loading the real registry validates every descriptor, including platform-specific ones.
Object.defineProperty(process, 'platform', { value: workerData });
const { pluginRegistry } = await import('./registry');
assert.ok(pluginRegistry.get('antigravity'));
