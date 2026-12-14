import { execa } from 'execa';

import { type DockerCommand, DockerCommandImages } from './docker-command-images.js';
import type { BuildCache } from './docker-image-policy.js';

export class DockerImages extends DockerCommandImages {
  constructor(options: { cache?: BuildCache; onOutput?: (line: string) => void } = {}) {
    super(realDocker, options);
  }
}

const realDocker: DockerCommand = async (args, { input, onOutput } = {}) => {
  const subprocess = execa('docker', args, { input, all: true, reject: false });
  subprocess.all?.on('data', (chunk: Buffer) => onOutput?.(chunk.toString()));
  return subprocess;
};
