// @@@vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { startAcpAdmissionFixture, stopAcpAdmissionFixture } from '../../support/acp-admission';

afterEach(stopAcpAdmissionFixture);

describe('native compaction termination over a child process stdio', () => {
  it('fails unaccepted input when the agent exits during compaction', async () => {
    const { sent } = await startAcpAdmissionFixture('exit');
    expect(await sent.admission).toMatchObject({ success: false });
    expect(await sent.completion).toMatchObject({ success: false });
  });
});
