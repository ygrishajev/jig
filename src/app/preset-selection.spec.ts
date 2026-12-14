import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { describe, expect, it, vi } from 'vitest';

import { everyStepOn, presetName } from '../../tests/support/builders.js';
import { InMemoryConfigSource, InMemoryPresetSource } from '../../tests/support/fakes.js';
import { operationContextIn } from '../../tests/support/repository-sources.js';
import { unwrap } from '../../tests/support/unwrap.js';
import { ConfigInvalid } from '../config/errors.js';
import { loadConfig } from '../config/load-config.js';
import type { PresetPick, PresetSelection } from '../config/presets.js';
import {
  prepareWithPreset,
  type PresetChooser,
  type PresetPreparation,
} from './preset-selection.js';

describe('prepareWithPreset', () => {
  it('keeps the config and asks for nothing when no preset is wanted', async () => {
    const { select, config, askForPreset } = setup();

    const { repository, presetName: applied } = unwrap(await select(undefined));

    expect(repository.config).toEqual(config);
    expect(applied).toBeUndefined();
    expect(askForPreset).not.toHaveBeenCalled();
  });

  it('applies the named preset without asking', async () => {
    const { select, name, reviewer, askForPreset } = setup();

    const { repository, presetName: applied } = unwrap(await select({ kind: 'named', name }));

    expect(repository.config.reviewer).toEqual(reviewer);
    expect(applied).toBe(name);
    expect(askForPreset).not.toHaveBeenCalled();
  });

  it('applies the preset the operator picks from those found', async () => {
    const { select, name, reviewer, askForPreset } = setup({ pick: 'preset' });

    const { repository, presetName: applied } = unwrap(await select({ kind: 'ask' }));

    expect(repository.config.reviewer).toEqual(reviewer);
    expect(applied).toBe(name);
    expect(askForPreset.mock.calls[0]?.[0].map((preset) => preset.name)).toEqual([name]);
  });

  it('keeps the config when the operator picks to use none', async () => {
    const { select, config } = setup({ pick: 'none' });

    const { repository, presetName: applied } = unwrap(await select({ kind: 'ask' }));

    expect(repository.config).toEqual(config);
    expect(applied).toBeUndefined();
  });

  it('refuses when nobody picks', async () => {
    const { select, askForPreset } = setup();

    const result = await select({ kind: 'ask' });

    expect(result.isErr() && result.error).toBeInstanceOf(ConfigInvalid);
    expect(askForPreset).toHaveBeenCalledOnce();
  });

  it('refuses without asking when there is no preset to pick', async () => {
    const { select, askForPreset } = setup({ empty: true, pick: 'none' });

    const result = await select({ kind: 'ask' });

    expect(result.isErr() && result.error).toBeInstanceOf(ConfigInvalid);
    expect(askForPreset).not.toHaveBeenCalled();
  });

  function setup(input: { empty?: boolean; pick?: PresetPick['kind'] } = {}) {
    const name = presetName();
    const reviewer = { provider: 'codex', model: faker.word.noun() } as const;
    const presetSource = new InMemoryPresetSource();
    if (!input.empty) presetSource.put(0, name, { reviewer });
    const configSource = new InMemoryConfigSource({ json: everyStepOn() });
    const pick: PresetPick | undefined =
      input.pick === 'preset' ? { kind: 'preset', name } : input.pick && { kind: 'none' };
    const askForPreset = vi.fn<PresetChooser['askForPreset']>(async () => pick);
    const preparation: PresetPreparation = {
      context: () => operationContextIn(faker.system.directoryPath()),
      ensureRepositoryRoot: async () => Result.ok(),
      readSavedCredentials: () => Result.ok({}),
      configSourceFor: () => configSource,
      presetSourceFor: () => presetSource,
      askForPreset,
    };
    return {
      name,
      reviewer,
      config: unwrap(loadConfig(configSource)),
      askForPreset,
      select: (preset: PresetSelection | undefined) => prepareWithPreset(preparation, { preset }),
    };
  }
});
