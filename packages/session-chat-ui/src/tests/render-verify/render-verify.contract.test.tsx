/**
 * Render-verify, stage 2 (browser): replay hand-cut scenarios and folded records (stage 1, tooling/render-verify/
 * fold.test.ts) through the real session page and write what the rules found to .report/report.json, with a
 * screenshot of the first frame each rule fired on. A report run: it fails only when the harness itself breaks.
 */
import { expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import type { TranscriptTurn } from '@session-chat/model';
import { recordOpenScenario, recordScenario, runScenario, type Report, type Scenario } from './driver';
import { handScenarios } from './scenarios';

const folded = import.meta.glob<{ name: string; steps: { lines: number; turns: TranscriptTurn[]; expected: { id: string; line: number; text: string }[] }[]; error: string | null }>(
  './.folded/*.json', { eager: true, import: 'default' });

const onlyRaw = (import.meta.env.VITE_RENDER_VERIFY_ONLY as string | undefined)?.split(',').filter(Boolean) ?? [];
const only = onlyRaw.length > 0 ? onlyRaw : null;
const scenarios: Scenario[] = [
  ...handScenarios,
  ...Object.values(folded).filter((f) => f.steps.length > 0).flatMap((f) => [recordScenario(f), recordOpenScenario(f)]),
].filter((s) => !only || only.some((o) => s.id.includes(o)));

it('replays every scenario and reports what the rules found', { timeout: 900_000 }, async () => {
  expect(scenarios.length).toBeGreaterThan(0);
  const reports: Report[] = [];
  for (const scenario of scenarios) reports.push(await runScenario(scenario, '.report/shots'));
  const foldErrors = Object.values(folded).filter((f) => f.error).map((f) => ({ name: f.name, error: f.error }));
  await commands.writeFile('.report/report.json', JSON.stringify({ at: new Date().toISOString(), foldErrors, reports }, null, 2));
});
