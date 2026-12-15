import { execa } from 'execa';

import type { DockerCommand } from './docker-command-images.js';

export const dockerExecutable: DockerCommand = async (args, { input, onOutput } = {}) => {
  const subprocess = execa('docker', args, { input, all: true, reject: false });
  subprocess.all?.on('data', (chunk: Buffer) => onOutput?.(chunk.toString()));
  return subprocess;
};
