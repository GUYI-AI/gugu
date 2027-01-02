import { eventEngine } from '../../../../../../shared/product-events';
import { productEventReporter } from '@/lib/diagnostics/productEvents';

/** One outcome per started flow. A retry gets its own reporter bound to the then-current account. */
export function loginEvent(providerId: string) {
  const report = productEventReporter();
  const engine = eventEngine(providerId);
  let done = false;
  return (outcome: 'ok' | 'start' | 'sign_in' | 'confirm') => {
    if (done) return;
    done = true;
    report(outcome === 'ok'
      ? { event: 'engine_login', engine, result: 'ok' }
      : { event: 'engine_login', engine, result: 'failed', reason: outcome });
  };
}
