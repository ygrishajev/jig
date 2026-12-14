import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { anImageBuildSpec } from '../../../tests/support/builders.js';
import { ImageBuildFailed } from '../../ports/sandbox-images.js';
import { classifyBuild, classifyInspect, dockerBuildArguments } from './docker-image-policy.js';

describe('docker image policy', () => {
  describe('classifyInspect', () => {
    it("reads the image's labels from a successful inspect", () => {
      const labels = { [faker.word.noun()]: faker.string.alphanumeric(8) };

      const result = classifyInspect(faker.word.noun(), {
        exitCode: 0,
        stdout: JSON.stringify(labels),
      });

      expect(result.unwrap()).toEqual(labels);
    });

    it('reads an image built without labels as having none', () => {
      const result = classifyInspect(faker.word.noun(), { exitCode: 0, stdout: 'null' });

      expect(result.unwrap()).toEqual({});
    });

    it.each([
      ['output that is not JSON', `${faker.lorem.word()} {`],
      ['labels whose values are not strings', JSON.stringify({ label: faker.number.int() })],
    ])('reports exit-zero %s as unreadable labels', (_case, stdout) => {
      const image = faker.word.noun();

      const result = classifyInspect(image, { exitCode: 0, stdout });

      expect(result.isErr() && result.error).toBeInstanceOf(ImageBuildFailed);
      expect(result.isErr() && result.error.message).toContain(image);
      expect(result.isErr() && result.error.message).toContain(stdout);
      expect(result.isErr() && result.error.output).toBe(stdout);
    });

    it('reports an exit-zero inspect that printed nothing as unreadable labels', () => {
      const result = classifyInspect(faker.word.noun(), { exitCode: 0 });

      expect(result.isErr() && result.error).toBeInstanceOf(ImageBuildFailed);
      expect(result.isErr() && result.error.output).toBe('');
    });

    it.each(['Error: No such image', 'Error response from daemon: no such object'])(
      'reports an image docker answers "%s" for as absent, not as a failure',
      (answer) => {
        const image = faker.word.noun();

        const result = classifyInspect(image, { exitCode: 1, stderr: `${answer}: ${image}` });

        expect(result.unwrap()).toBeUndefined();
      },
    );

    it("carries docker's own words when docker could not be queried", () => {
      const image = faker.word.noun();
      const stderr = `Cannot connect to the Docker daemon ${faker.lorem.sentence()}`;

      const result = classifyInspect(image, { exitCode: 1, stderr: `${stderr}\n` });

      expect(result.isErr() && result.error).toBeInstanceOf(ImageBuildFailed);
      expect(result.isErr() && result.error.message).toContain(image);
      expect(result.isErr() && result.error.message).toContain(stderr);
      expect(result.isErr() && result.error.output).toBe(stderr);
    });

    it('reports a failed inspect that said nothing as a failure with no output', () => {
      const result = classifyInspect(faker.word.noun(), { exitCode: 1 });

      expect(result.isErr() && result.error.output).toBe('');
    });

    it('carries why docker did not run when the process never started', () => {
      const shortMessage = `Command failed with ENOENT: docker ${faker.lorem.words(3)}`;

      const result = classifyInspect(faker.word.noun(), {
        shortMessage: `${shortMessage}\n`,
        stderr: 'No such image',
      });

      expect(result.isErr() && result.error.message).toContain(shortMessage);
      expect(result.isErr() && result.error.output).toBe(shortMessage);
    });
  });

  describe('classifyBuild', () => {
    it('reports a build that exited zero as done', () => {
      const result = classifyBuild(faker.word.noun(), { exitCode: 0, all: faker.lorem.lines(3) });

      expect(result.isOk()).toBe(true);
    });

    it.each([1, 30])('carries all of a failed build output of %i lines', (lineCount) => {
      const tag = faker.word.noun();
      const all = outputLines(lineCount).join('\n');

      const result = classifyBuild(tag, { exitCode: 1, all });

      expect(result.isErr() && result.error).toBeInstanceOf(ImageBuildFailed);
      expect(result.isErr() && result.error.message).toContain(tag);
      expect(result.isErr() && result.error.message).toContain(all);
      expect(result.isErr() && result.error.output).toBe(all);
    });

    it('carries only the last 30 lines of a longer failed build output', () => {
      const lines = outputLines(31);

      const result = classifyBuild(faker.word.noun(), { exitCode: 1, all: lines.join('\n') });

      expect(result.isErr() && result.error.output).toBe(lines.slice(1).join('\n'));
    });

    it('counts a trailing newline as the last of the 30 lines it carries', () => {
      const lines = outputLines(30);

      const result = classifyBuild(faker.word.noun(), {
        exitCode: 1,
        all: `${lines.join('\n')}\n`,
      });

      expect(result.isErr() && result.error.output).toBe(`${lines.slice(1).join('\n')}\n`);
    });

    it('reports a failed build that printed nothing with no output', () => {
      const result = classifyBuild(faker.word.noun(), { exitCode: 1 });

      expect(result.isErr() && result.error).toBeInstanceOf(ImageBuildFailed);
      expect(result.isErr() && result.error.output).toBe('');
    });

    it('carries why docker did not run when the build never started', () => {
      const shortMessage = `Command failed with ENOENT: docker ${faker.lorem.words(3)}`;

      const result = classifyBuild(faker.word.noun(), {
        shortMessage: `${shortMessage}\n`,
        all: faker.lorem.lines(2),
      });

      expect(result.isErr() && result.error.output).toBe(shortMessage);
    });

    it('reports a build that never started and gave no reason with no output', () => {
      const result = classifyBuild(faker.word.noun(), {});

      expect(result.isErr() && result.error.output).toBe('');
    });
  });

  describe('dockerBuildArguments', () => {
    it('passes every build arg and label as its own flag', () => {
      const uid = faker.number.int({ min: 1000, max: 60000 });
      const label = faker.word.noun();
      const value = faker.string.alphanumeric(12);

      const args = dockerBuildArguments(
        anImageBuildSpec({ buildArgs: { AGENT_UID: uid }, labels: { [label]: value } }),
      );

      expect(flagValues(args, '--build-arg')).toEqual([`AGENT_UID=${uid}`]);
      expect(flagValues(args, '--label')).toEqual([`${label}=${value}`]);
    });

    it('passes no label flags for a spec without labels', () => {
      const args = dockerBuildArguments(anImageBuildSpec({ labels: undefined }));

      expect(flagValues(args, '--label')).toEqual([]);
    });

    it('tags the image it builds', () => {
      const spec = anImageBuildSpec();

      expect(flagValues(dockerBuildArguments(spec), '-t')).toEqual([spec.tag]);
    });

    it('builds from the context directory when there is no Dockerfile text', () => {
      const contextDirectory = faker.system.directoryPath();

      const args = dockerBuildArguments(anImageBuildSpec({ contextDirectory }));

      expect(args.at(-1)).toBe(contextDirectory);
    });

    it('builds from the working directory when given neither a context nor Dockerfile text', () => {
      const args = dockerBuildArguments(
        anImageBuildSpec({ contextDirectory: undefined, dockerfile: undefined }),
      );

      expect(args.at(-1)).toBe('.');
    });

    it('reads the Dockerfile from stdin when it is given as text', () => {
      const args = dockerBuildArguments(
        anImageBuildSpec({
          contextDirectory: faker.system.directoryPath(),
          dockerfile: faker.lorem.lines(2),
        }),
      );

      expect(args.at(-1)).toBe('-');
    });

    it('uses plain docker build without a shared cache', () => {
      const args = dockerBuildArguments(anImageBuildSpec());

      expect(args.slice(0, 1)).toEqual(['build']);
      expect(args).not.toContain('--cache-from');
    });

    it('builds with buildx through a cache scoped to the tag when the cache is gha', () => {
      const name = faker.string.alphanumeric(8);
      const spec = anImageBuildSpec({ tag: `ghcr.io/${name}/sandcastle_image:v1.2` });

      const args = dockerBuildArguments(spec, 'gha');

      const scope = `ghcr-io-${name}-sandcastle-image-v1-2`;
      expect(args.slice(0, 3)).toEqual(['buildx', 'build', '--load']);
      expect(flagValues(args, '--cache-from')).toEqual([`type=gha,scope=${scope}`]);
      expect(flagValues(args, '--cache-to')).toEqual([`type=gha,mode=max,scope=${scope}`]);
    });
  });
});

function outputLines(count: number) {
  return Array.from({ length: count }, (_, index) => `#${index} ${faker.lorem.words(3)}`);
}

function flagValues(args: string[], flag: string) {
  return args.flatMap((arg, index) => (arg === flag ? [args[index + 1]] : []));
}
