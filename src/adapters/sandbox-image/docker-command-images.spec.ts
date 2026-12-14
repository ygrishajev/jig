import { faker } from '@faker-js/faker';
import { describe, expect, it, vi } from 'vitest';

import { anImageBuildSpec } from '../../../tests/support/builders.js';
import { ImageBuildFailed } from '../../ports/sandbox-images.js';
import { type DockerCommand, DockerCommandImages } from './docker-command-images.js';
import type { DockerOutcome } from './docker-image-policy.js';

describe('DockerCommandImages', () => {
  it('inspects the image and answers with the labels docker printed', async () => {
    const image = faker.word.noun();
    const labels = { [faker.word.noun()]: faker.string.alphanumeric(8) };
    const { images, docker } = setup({ outcome: { exitCode: 0, stdout: JSON.stringify(labels) } });

    const result = await images.labels(image);

    expect(result.unwrap()).toEqual(labels);
    expect(docker.mock.lastCall?.[0]).toEqual([
      'image',
      'inspect',
      image,
      '--format',
      '{{json .Config.Labels}}',
    ]);
  });

  it('hands the Dockerfile text and the output listener to the build', async () => {
    const onOutput = vi.fn();
    const dockerfile = faker.lorem.lines(2);
    const { images, docker } = setup({ outcome: { exitCode: 0, all: '' }, onOutput });

    const result = await images.build(anImageBuildSpec({ dockerfile }));

    expect(result.isOk()).toBe(true);
    expect(docker.mock.lastCall?.[1]).toEqual({ input: dockerfile, onOutput });
  });

  it('builds with the cache it was given', async () => {
    const { images, docker } = setup({ outcome: { exitCode: 0, all: '' }, cache: 'gha' });

    await images.build(anImageBuildSpec());

    expect(docker.mock.lastCall?.[0].slice(0, 2)).toEqual(['buildx', 'build']);
  });

  it('reports a failed build with what docker printed', async () => {
    const all = faker.lorem.lines(3);
    const { images } = setup({ outcome: { exitCode: 1, all } });

    const result = await images.build(anImageBuildSpec());

    expect(result.isErr() && result.error).toBeInstanceOf(ImageBuildFailed);
    expect(result.isErr() && result.error.output).toBe(all);
  });

  it.each([
    ['labels', (images: DockerCommandImages) => images.labels(faker.word.noun())],
    ['build', (images: DockerCommandImages) => images.build(anImageBuildSpec())],
  ])('turns a docker command that rejects during %s into a failure', async (_case, call) => {
    const cause = faker.lorem.sentence();
    const { images } = setup({ rejection: new Error(cause) });

    const result = await call(images);

    expect(result.isErr() && result.error).toBeInstanceOf(ImageBuildFailed);
    expect(result.isErr() && result.error.message).toContain(cause);
  });

  function setup(input: {
    outcome?: DockerOutcome;
    rejection?: Error;
    cache?: 'gha';
    onOutput?: (line: string) => void;
  }) {
    const docker = vi.fn<DockerCommand>(async () => {
      if (input.rejection) throw input.rejection;
      return input.outcome ?? {};
    });
    const images = new DockerCommandImages(docker, {
      cache: input.cache,
      onOutput: input.onOutput,
    });
    return { images, docker };
  }
});
