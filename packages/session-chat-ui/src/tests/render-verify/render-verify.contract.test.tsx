/**
 * Render-verify, stage 2 (browser): replay hand-cut scenarios and folded records (stage 1, tooling/render-verify/
 * fold.test.ts) through the real session page and its host's update path, under each timing (driver.ts TIMINGS),
 * and write what the rules found to .report/report.json, with a screenshot of the first frame each rule fired on.
 * A report run: it fails only when the harness itself breaks.
 */
import { expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { recordOpenScenario, recordScenario, runScenario, TIMINGS, type Folded, type Report, type Scenario } from './driver';
import { handScenarios } from './scenarios';

const folded = import.meta.glob('./.folded/*.json', { eager: true, import: 'default' }) as unknown as Record<string, Folded>;

const onlyRaw = (import.meta.env.VITE_RENDER_VERIFY_ONLY as string | undefined)?.split(',').filter(Boolean) ?? [];
const only = onlyRaw.length > 0 ? onlyRaw : null;
const scenarios: Scenario[] = [
  ...handScenarios,
  ...Object.values(folded).filter((f) => f.steps.length > 0)
    .flatMap((f) => [...TIMINGS.map((timing) => recordScenario(f, timing)), recordOpenScenario(f)]),
].filter((s) => !only || only.some((o) => s.id.includes(o)));

it('replays every scenario and reports what the rules found', { timeout: 2_700_000 }, async () => {
  expect(scenarios.length).toBeGreaterThan(0);
  const reports: Report[] = [];
  for (const scenario of scenarios) reports.push(await runScenario(scenario, '.report/shots'));
  const foldErrors = Object.values(folded).filter((f) => f.error).map((f) => ({ name: f.name, error: f.error }));
  await commands.writeFile('.report/report.json', JSON.stringify({ at: new Date().toISOString(), foldErrors, reports }, null, 2));
});
