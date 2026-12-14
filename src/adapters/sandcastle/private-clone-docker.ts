import { execa, execaSync } from 'execa';
import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import { openRepo } from '../git/repository.js';
import {
  type DockerCli,
  type PrivateClone,
  privateClone,
  type PrivateCloneHost,
  type PrivateCloneSettings,
} from './private-clone-policy.js';

export interface PrivateCloneOptions extends PrivateCloneSettings {
  docker?: DockerCli;
}

/** A private clone in a real docker container, built from files and git on this host. */
export function privateCloneDocker({
  docker = realDocker,
  ...settings
}: PrivateCloneOptions): PrivateClone {
  return privateClone(settings, hostFor(docker));
}

const realDocker: DockerCli = {
  run: async (args, { stdin, onLine } = {}) => {
    const { exitCode, stdout, stderr } = await execa('docker', args, {
      reject: false,
      input: stdin,
      maxBuffer: 256 * 1024 ** 2,
      stdout: onLine
        ? function* (line: unknown) {
            onLine(String(line));
            yield line;
          }
        : 'pipe',
    });
    return { exitCode: exitCode ?? 1, stdout, stderr };
  },
  copyIn: async (hostPath, target) => {
    await execa('docker', ['cp', hostPath, target]);
  },
  stream: (args) => {
    const subprocess = execa('docker', args, { reject: false, buffer: false, stderr: 'ignore' });
    return {
      stdout: subprocess.stdout,
      finished: subprocess.then(({ exitCode }) => exitCode ?? 1),
    };
  },
  remove: async (container) => {
    await execa('docker', ['rm', '-f', container], { reject: false });
  },
  removeOnExit: (container) => {
    const removeNow = (): void => {
      execaSync('docker', ['rm', '-f', container], { reject: false, stdio: 'ignore' });
    };
    process.on('exit', removeNow);
    return () => process.off('exit', removeNow);
  },
};

function hostFor(docker: DockerCli): PrivateCloneHost {
  return {
    docker,
    container: `jig-sandbox-${randomUUID()}`,
    user:
      process.getuid && process.getgid
        ? { uid: process.getuid(), gid: process.getgid() }
        : undefined,
    homeDirectory: homedir(),
    withBundle: async (repoPath, refs, use) => {
      const directory = await mkdtemp(path.join(tmpdir(), 'jig-bundle-'));
      try {
        const bundle = path.join(directory, 'in.bundle');
        await openRepo(repoPath).raw(['bundle', 'create', bundle, ...refs]);
        await use(bundle);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
    configuredExcludesFile: (repoPath) =>
      openRepo(repoPath)
        .raw(['config', '--path', 'core.excludesFile'])
        .catch(() => ''),
    readFileIfPresent: (file) => (existsSync(file) ? readFileSync(file, 'utf-8') : undefined),
    createFile: (file) => createWriteStream(file, { flags: 'wx', mode: 0o600 }),
    removeFile: (file) => rm(file, { force: true }),
  };
}

export type { DockerCli } from './private-clone-policy.js';
export { shellQuote } from './private-clone-policy.js';
