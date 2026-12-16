import { faker } from '@faker-js/faker';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { aCommit, aSliceStepLocation, runId, sliceId } from '../../../tests/support/builders.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import type { MetricRecord } from '../../domain/metrics.js';
import type { RunId } from '../../domain/run-id.js';
import { MetricsLogCorrupt } from '../../ports/run-state-failures.js';
import { MetricsLog } from './metrics-log.js';
import { stateDirectory } from './run-paths.js';

describe('MetricsLog', () => {
  it('reads back every record it appended, in order', async () => {
    const { log, id } = await setup();
    const records = [stepRecord(id), retryRecord(id), stepRecord(id)];

    for (const record of records) log.append(record);

    expect(log.readAll().unwrap()).toEqual(records);
  });

  it('reads no records for a run that has none yet', async () => {
    const { log } = await setup();

    expect(log.readAll().unwrap()).toEqual([]);
  });

  it('leaves out a last line cut short by a process killed mid-append', async () => {
    const { log, id, appendRaw } = await setup();
    const complete = [stepRecord(id), retryRecord(id)];
    for (const record of complete) log.append(record);

    appendRaw(tornLine(stepRecord(id)));

    expect(log.readAll().unwrap()).toEqual(complete);
  });

  it('appends after a torn last line without gluing onto it', async () => {
    const { log, id, appendRaw, reopen } = await setup();
    const first = stepRecord(id);
    log.append(first);
    appendRaw(tornLine(stepRecord(id)));
    const next = retryRecord(id);

    reopen().append(next);

    expect(reopen().readAll().unwrap()).toEqual([first, next]);
  });

  it.each([
    ['is not JSON', () => faker.lorem.word()],
    ['is not a metric record', () => JSON.stringify({ kind: faker.word.noun() })],
    [
      'names a slice without its status',
      () => {
        const { location, ...record } = retryRecord(runId());
        return JSON.stringify({ ...record, location: { ...location, sliceId: sliceId() } });
      },
    ],
    [
      'names a slice step without its attempt',
      () => {
        const { location, ...record } = stepRecord(runId());
        return JSON.stringify({ ...record, location: { ...location, sliceAttempt: undefined } });
      },
    ],
    [
      'names a slice step whose attempt is not a positive whole number',
      () => {
        const sliceAttempt = faker.helpers.arrayElement([0, -1, 1.5]);
        const { location, ...record } = stepRecord(runId());
        return JSON.stringify({ ...record, location: { ...location, sliceAttempt } });
      },
    ],
    [
      'names an outcome no step reports',
      () => JSON.stringify({ ...stepRecord(runId()), outcome: faker.lorem.word() }),
    ],
  ])(
    'refuses a complete line in the middle that %s, naming that line',
    async (_case, corruptLine) => {
      const { log, id, appendRaw } = await setup();
      const recordsBefore = faker.number.int({ min: 1, max: 5 });
      for (let index = 0; index < recordsBefore; index += 1) log.append(stepRecord(id));
      appendRaw(`${corruptLine()}\n`);
      log.append(retryRecord(id));

      const read = log.readAll();

      expect(read.isErr() && read.error).toBeInstanceOf(MetricsLogCorrupt);
      expect(read.isErr() && read.error.message).toMatch(
        new RegExp(`^Line ${recordsBefore + 1} of `),
      );
    },
  );

  async function setup() {
    const repoRoot = await tempDirectory('jig-metrics-');
    const id = runId();
    const reopen = () => new MetricsLog(repoRoot, id);
    const appendRaw = (text: string) =>
      appendFileSync(path.join(stateDirectory(repoRoot, id), 'metrics.jsonl'), text);
    return { log: reopen(), id, appendRaw, reopen };
  }
});

function tornLine(record: MetricRecord) {
  const line = JSON.stringify(record);
  return line.slice(0, faker.number.int({ min: 1, max: line.length - 1 }));
}

function stepRecord(id: RunId): MetricRecord {
  return {
    kind: 'step',
    at: faker.date.recent().toISOString(),
    runId: id,
    location: aSliceStepLocation(),
    outcome: 'implemented',
    durationMs: faker.number.int({ min: 1, max: 600_000 }),
    commit: aCommit(),
  };
}

function retryRecord(id: RunId): MetricRecord {
  return {
    kind: 'retry',
    at: faker.date.recent().toISOString(),
    runId: id,
    location: { phase: 'describing' },
    reason: faker.lorem.sentence(),
  };
}
