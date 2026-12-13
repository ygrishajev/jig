import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { anAgentCall, aRunState } from '../../../tests/support/builders.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { RunStateInvalid } from '../../ports/run-state-failures.js';
import { LocalRunStore } from './local-run-store.js';
import { stateDirectory } from './run-paths.js';

describe('LocalRunStore', () => {
  it('refuses a run saved without the agent calls, jig version and save time every run records', async () => {
    const { store, repoRoot } = await setup();
    const state = aRunState({ agentCalls: [anAgentCall()] });
    await store.save(state);
    const { agentCalls: _calls, jigVersion: _version, savedAt: _savedAt, ...older } = state;
    await writeFile(
      path.join(stateDirectory(repoRoot, state.runId), 'run.json'),
      JSON.stringify(older),
    );

    const loaded = await store.load(state.runId);

    expect(loaded.isErr() && loaded.error).toBeInstanceOf(RunStateInvalid);
  });

  async function setup() {
    const repoRoot = await tempDirectory('jig-store-');
    return { store: new LocalRunStore(repoRoot), repoRoot };
  }
});
