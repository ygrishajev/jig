import { faker } from '@faker-js/faker';
import { describe, expect, it, vi } from 'vitest';

import { ImageBuildFailed, type ImageBuildSpec } from '../../ports/sandbox-images.js';
import { type DockerCommand, DockerImages, type DockerOutcome } from './docker-images.js';

describe('DockerImages', () => {
  describe('labels', () => {
    it("reads the image's labels from a successful inspect", async () => {
      const labels = { [faker.word.noun()]: faker.string.alphanumeric(8) };
      const { images } = setup({ outcome: { exitCode: 0, stdout: JSON.stringify(labels) } });

      const result = await images.labels(faker.word.noun());

      expect(result.unwrap()).toEqual(labels);
    });

    it('reads an image built without labels as having none', async () => {
      const { images } = setup({ outcome: { exitCode: 0, stdout: 'null' } });

      expect((await images.labels(faker.word.noun())).unwrap()).toEqual({});
    });

    it('reports exit-zero output that is not JSON as unreadable labels', async () => {
      const image = faker.word.noun();
      const stdout = `${faker.lorem.word()} {`;
      const { images } = setup({ outcome: { exitCode: 0, stdout } });

      const result = await images.labels(image);

      expect(result.isErr() && result.error).toBeInstanceOf(ImageBuildFailed);
      expect(result.isErr() && result.error.message).toContain(image);
      expect(result.isErr() && result.error.message).toContain(stdout);
      expect(result.isErr() && result.error.output).toBe(stdout);
    });

    it('reports labels whose values are not strings as unreadable', async () => {
      const image = faker.word.noun();
      const stdout = JSON.stringify({ [faker.word.noun()]: faker.number.int() });
      const { images } = setup({ outcome: { exitCode: 0, stdout } });

      const result = await images.labels(image);

      expect(result.isErr() && result.error).toBeInstanceOf(ImageBuildFailed);
      expect(result.isErr() && result.error.message).toContain(image);
      expect(result.isErr() && result.error.message).toContain(stdout);
      expect(result.isErr() && result.error.output).toBe(stdout);
    });

    it('reports an image that is not there as absent, not as a failure', async () => {
      const image = faker.word.noun();
      const { images } = setup({
        outcome: { exitCode: 1, stderr: `Error: No such image: ${image}` },
      });

      const result = await images.labels(image);

      expect(result.unwrap()).toBeUndefined();
    });

    it("carries docker's own words when docker could not be queried", async () => {
      const stderr = `Cannot connect to the Docker daemon ${faker.lorem.sentence()}`;
      const { images } = setup({ outcome: { exitCode: 1, stderr: `${stderr}\n` } });

      const result = await images.labels(faker.word.noun());

      expect(result.isErr() && result.error.message).toContain(stderr);
      expect(result.isErr() && result.error.output).toBe(stderr);
    });

    it('carries why docker did not run when the process never started', async () => {
      const shortMessage = `Command failed with ENOENT: docker ${faker.lorem.words(3)}`;
      const { images } = setup({ outcome: { shortMessage, stderr: 'No such image' } });

      const result = await images.labels(faker.word.noun());

      expect(result.isErr() && result.error.message).toContain(shortMessage);
      expect(result.isErr() && result.error.output).toBe(shortMessage);
    });
  });

  describe('build', () => {
    it('passes every build arg and label as its own flag', async () => {
      const uid = faker.number.int({ min: 1000, max: 60000 });
      const label = faker.word.noun();
      const value = faker.string.alphanumeric(12);
      const { images, spec, buildArguments } = setup({
        spec: { buildArgs: { AGENT_UID: uid }, labels: { [label]: value } },
      });

      await images.build(spec);

      expect(flagValues(buildArguments(), '--build-arg')).toEqual([`AGENT_UID=${uid}`]);
      expect(flagValues(buildArguments(), '--label')).toEqual([`${label}=${value}`]);
    });

    it('tags the image it builds', async () => {
      const { images, spec, buildArguments } = setup({});

      await images.build(spec);

      expect(flagValues(buildArguments(), '-t')).toEqual([spec.tag]);
    });

    it('builds from the context directory when there is no Dockerfile text', async () => {
      const contextDirectory = faker.system.directoryPath();
      const { images, spec, buildArguments } = setup({ spec: { contextDirectory } });

      await images.build(spec);

      expect(buildArguments().at(-1)).toBe(contextDirectory);
    });

    it('reads the Dockerfile from stdin when it is given as text', async () => {
      const dockerfile = faker.lorem.lines(2);
      const { images, spec, docker, buildArguments } = setup({
        spec: { contextDirectory: faker.system.directoryPath(), dockerfile },
      });

      await images.build(spec);

      expect(buildArguments().at(-1)).toBe('-');
      expect(docker.mock.lastCall?.[1]?.input).toBe(dockerfile);
    });

    it('uses plain docker build without a shared cache', async () => {
      const { images, spec, buildArguments } = setup({});

      await images.build(spec);

      expect(buildArguments().slice(0, 1)).toEqual(['build']);
    });

    it('builds with buildx through a cache scoped to the tag when the cache is gha', async () => {
      const { images, spec, buildArguments } = setup({
        spec: { tag: `sandcastle:${faker.word.noun()}` },
        cache: 'gha',
      });

      await images.build(spec);

      const scope = spec.tag.replace(':', '-');
      expect(buildArguments().slice(0, 3)).toEqual(['buildx', 'build', '--load']);
      expect(flagValues(buildArguments(), '--cache-from')).toEqual([`type=gha,scope=${scope}`]);
      expect(flagValues(buildArguments(), '--cache-to')).toEqual([
        `type=gha,mode=max,scope=${scope}`,
      ]);
    });
  });

  function setup(input: {
    outcome?: DockerOutcome;
    spec?: Partial<ImageBuildSpec>;
    cache?: 'gha';
  }) {
    const outcome = input.outcome ?? { exitCode: 0, stdout: '', all: '' };
    const docker = vi.fn<DockerCommand>(async () => outcome);
    const images = new DockerImages({ docker, cache: input.cache });
    const spec: ImageBuildSpec = { tag: faker.word.noun(), buildArgs: {}, ...input.spec };
    const buildArguments = () => docker.mock.lastCall?.[0] ?? [];
    return { images, spec, docker, buildArguments };
  }
});

function flagValues(args: string[], flag: string) {
  return args.flatMap((arg, index) => (arg === flag ? [args[index + 1]] : []));
}
