// PROBE ONLY (cold-open step timings) - not for merge.
const steps: Array<Record<string, unknown>> = [];
const acc = new Map<string, { ms: number; n: number; bytes: number }>();
export const openTrace = {
  now: () => performance.now(),
  step(step: string, since: number, detail?: Record<string, unknown>) { steps.push({ step, ms: Math.round((performance.now() - since) * 10) / 10, ...detail }); },
  add(key: string, since: number, bytes = 0) {
    const one = acc.get(key) ?? { ms: 0, n: 0, bytes: 0 };
    one.ms += performance.now() - since; one.n += 1; one.bytes += bytes; acc.set(key, one);
  },
  drain() {
    const out = { steps: steps.splice(0), totals: Object.fromEntries([...acc].map(([k, v]) => [k, { ms: Math.round(v.ms), n: v.n, bytes: v.bytes }])) };
    acc.clear();
    return out;
  },
};
