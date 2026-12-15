import { faker } from '@faker-js/faker';
import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { anImageBuildSpec } from '../../../tests/support/builders.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { ImageBuildFailed } from '../../ports/sandbox-images.js';
import { DockerCommandImages } from './docker-command-images.js';
import { dockerExecutable } from './docker-images.js';

describe('DockerCommandImages against a docker executable', () => {
  it('reads labels from what docker printed for the arguments it was given', async () => {
    const image = faker.word.noun();
    const { images } = await setup({ script: `printf '{"args":"%s"}' "$*"` });

    const result = await images.labels(image);

    expect(result.unwrap()).toEqual({
      args: `image inspect ${image} --format {{json .Config.Labels}}`,
    });
  });

  it('feeds the Dockerfile to the build on stdin and forwards its output as it comes', async () => {
    const dockerfile = faker.lorem.lines(3);
    const { images, output } = await setup({ script: 'cat' });

    const result = await images.build(anImageBuildSpec({ dockerfile }));

    expect(result.isOk()).toBe(true);
    expect(output.join('')).toBe(dockerfile);
  });

  it('reports a failed build with what docker wrote to stderr', async () => {
    const { images } = await setup({ script: 'echo broken >&2; exit 3' });

    const result = await images.build(anImageBuildSpec());

    expect(result.isErr() && result.error).toBeInstanceOf(ImageBuildFailed);
    expect(result.isErr() && result.error.output).toBe('broken');
  });

  it('reports why docker did not run when there is no docker executable', async () => {
    const { images } = await setup({});

    const result = await images.build(anImageBuildSpec());

    expect(result.isErr() && result.error.output).toContain('ENOENT');
  });

  async function setup(input: { script?: string }) {
    const directory = await tempDirectory();
    if (input.script === undefined) vi.stubEnv('PATH', directory);
    else {
      const executable = path.join(directory, 'docker');
      await writeFile(executable, `#!/bin/sh\n${input.script}\n`);
      await chmod(executable, 0o755);
      vi.stubEnv('PATH', `${directory}${path.delimiter}${process.env.PATH}`);
    }
    const output: string[] = [];
    const images = new DockerCommandImages(dockerExecutable, {
      onOutput: (chunk) => output.push(chunk),
    });
    return { images, output };
  }
});
