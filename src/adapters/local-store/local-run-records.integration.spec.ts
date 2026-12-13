import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { anAgentCall, aRunState, sliceId } from '../../../tests/support/builders.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { unwrap } from '../../../tests/support/unwrap.js';
import type { RunState } from '../../domain/run-state.js';
import { LocalRunRecords } from './local-run-records.js';
import { MetricsLog } from './metrics-log.js';

describe('LocalRunRecords', () => {
  it("totals the run's saved agent calls on a machine that logged none of its steps", async () => {
    const state = aRunState({ agentCalls: [anAgentCall(), anAgentCall({ usage: undefined })] });
    const { records } = await setup();

    const summary = unwrap(records.metricsSummary(state));

    expect(summary.wholeRun.calls).toBe(state.agentCalls.length);
    expect(summary.thisMachine.steps).toBe(0);
  });

  it("totals this machine's steps from its log and the agent calls only from the run's state", async () => {
    const state = aRunState({ agentCalls: [anAgentCall()] });
    const { records, logStep } = await setup();
    logStep(state);
    logStep(state);

    const summary = unwrap(records.metricsSummary(state));

    expect(summary.thisMachine.steps).toBe(2);
    expect(summary.wholeRun.calls).toBe(1);
  });

  async function setup() {
    const repoRoot = await tempDirectory('jig-records-');
    const logStep = ({ runId }: RunState) =>
      new MetricsLog(repoRoot, runId).append({
        kind: 'step',
        at: faker.date.recent().toISOString(),
        runId,
        location: { phase: 'slices', sliceId: sliceId(), sliceStatus: 'pending' },
        outcome: 'implemented',
        durationMs: faker.number.int({ min: 1, max: 60_000 }),
      });
    return { records: new LocalRunRecords(repoRoot), logStep };
  }
});
