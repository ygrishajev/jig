import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { anAgentCall, aRunState } from '../../tests/support/builders.js';
import { InMemoryRunStore } from '../../tests/support/fakes.js';
import { InMemoryPendingAgentCalls } from '../adapters/run-store/in-memory-pending-agent-calls.js';
import type { AgentCall } from '../domain/agent-call.js';
import { RemoteUnavailable } from '../ports/git-failures.js';
import type { RunStore } from '../ports/run-store.js';
import { checkpointWithAgentCalls } from './checkpoint.js';

describe('checkpointWithAgentCalls', () => {
  it('saves the pending calls after those the run holds and stops holding them as pending', async () => {
    const saved = anAgentCall();
    const pending = [anAgentCall(), anAgentCall()];
    const { checkpoint, store, calls } = setup({ pending });
    const state = aRunState({ agentCalls: [saved] });

    const checkpointed = await checkpoint(state);

    expect(checkpointed.isOk() && checkpointed.value.agentCalls).toEqual([saved, ...pending]);
    expect(store.saved.map((copy) => copy.agentCalls)).toEqual([[saved, ...pending]]);
    expect(calls.snapshot()).toEqual([]);
  });

  it('keeps the calls pending when the save fails, so the next save takes them', async () => {
    const pending = [anAgentCall()];
    const failure = new RemoteUnavailable({ message: faker.lorem.sentence() });
    const { checkpoint, calls } = setup({
      pending,
      store: mock<RunStore>({ save: vi.fn(async () => Result.err(failure)) }),
    });

    const checkpointed = await checkpoint(aRunState());

    expect(checkpointed.isErr() && checkpointed.error).toBe(failure);
    expect(calls.snapshot()).toEqual(pending);
  });

  it('saves a call once when a save that failed part way left it in the run', async () => {
    const call = anAgentCall();
    const { checkpoint, store } = setup({ pending: [call] });

    await checkpoint(aRunState({ agentCalls: [call] }));

    expect(store.saved[0].agentCalls).toEqual([call]);
  });

  it('leaves a call that finished during the save pending for the next one', async () => {
    const calls = new InMemoryPendingAgentCalls();
    const before = anAgentCall();
    const during = anAgentCall();
    calls.record(before);
    const store = new InMemoryRunStore();
    const saveRecordingACall: RunStore['save'] = async (state) => {
      calls.record(during);
      return store.save(state);
    };
    const { checkpoint } = setup({ calls, store: mock<RunStore>({ save: saveRecordingACall }) });

    const checkpointed = await checkpoint(aRunState());

    expect(checkpointed.isOk() && checkpointed.value.agentCalls).toEqual([before]);
    expect(calls.snapshot()).toEqual([during]);
  });

  function setup(input: {
    pending?: AgentCall[];
    calls?: InMemoryPendingAgentCalls;
    store?: RunStore;
  }) {
    const calls = input.calls ?? new InMemoryPendingAgentCalls();
    for (const call of input.pending ?? []) calls.record(call);
    const store = new InMemoryRunStore();
    const checkpoint = (state: Parameters<typeof checkpointWithAgentCalls>[0]) =>
      checkpointWithAgentCalls(state, { store: input.store ?? store, calls });
    return { checkpoint, store, calls };
  }
});
