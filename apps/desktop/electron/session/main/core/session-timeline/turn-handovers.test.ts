import { describe, expect, it } from 'vitest';
import { publicResourceReading } from '@shared/resource-monitor-public';
import type { ResourceSnapshot } from '@shared/resource-monitor';
import { countTurnHandover, turnHandoverCounts } from './turn-handovers';

describe('turn handovers are counted by harness and outcome, numbers only', () => {
  it('adds up each outcome per harness and hands out a copy', () => {
    countTurnHandover('qwen', 'kept');
    countTurnHandover('qwen', 'kept');
    countTurnHandover('qwen', 'no-receipt');
    countTurnHandover('pi', 'ambiguous');
    const counts = turnHandoverCounts();
    expect(counts).toEqual({ qwen: { kept: 2, 'no-receipt': 1 }, pi: { ambiguous: 1 } });
    counts.qwen!.kept = 99;
    expect(turnHandoverCounts().qwen!.kept).toBe(2);
  });

  it('reaches the public reading (perf.snapshot) as they are', () => {
    const snapshot = { timestamp: 1, cpuCount: 1, totalMemoryBytes: 1, app: {}, appProcesses: [], entries: [], turnHandovers: { codex: { kept: 3 } } } as ResourceSnapshot;
    expect(publicResourceReading(snapshot).turnHandovers).toEqual({ codex: { kept: 3 } });
  });
});
