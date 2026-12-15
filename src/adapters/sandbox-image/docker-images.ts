import { execa } from 'execa';
import type { Logger } from 'pino';

import type { JigEnvironment } from '../../config/environment.js';
import type { SandboxImages } from '../../ports/sandbox-images.js';
import { type DockerCommand, DockerCommandImages } from './docker-command-images.js';

/** Images the docker executable builds and inspects, with its build output logged at debug. */
export function dockerImages(log: Logger, environment: JigEnvironment): SandboxImages {
  return new DockerCommandImages(dockerExecutable, {
    cache: environment.imageCache,
    onOutput: (line) => log.debug(line.trimEnd()),
  });
}

const dockerExecutable: DockerCommand = async (args, { input, onOutput } = {}) => {
  const subprocess = execa('docker', args, { input, all: true, reject: false });
  subprocess.all?.on('data', (chunk: Buffer) => onOutput?.(chunk.toString()));
  return subprocess;
};
