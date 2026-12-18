import { faker } from '@faker-js/faker';
import { panic } from 'better-result';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { FileNotStaged } from '../../ports/agent-session.js';
import { GitCommandFailed } from '../../ports/git-failures.js';
import {
  type DockerCli,
  privateClone,
  type PrivateCloneHost,
  type PrivateCloneSettings,
  shellQuote,
} from './private-clone-policy.js';

describe('privateClone', () => {
  describe('starting the container', () => {
    it('starts a detached, named container as the host user, from the image', async () => {
      const user = { uid: faker.number.int({ max: 60000 }), gid: faker.number.int({ max: 60000 }) };
      const { create, startArguments, host, settings } = setup({ user });

      await create();

      const args = startArguments();
      expect(args.slice(0, 6)).toEqual([
        'run',
        '-d',
        '--name',
        host.container,
        '--user',
        `${user.uid}:${user.gid}`,
      ]);
      expect(args.at(-1)).toBe(settings.imageName);
    });

    it('names no user where the host has none', async () => {
      const { create, startArguments } = setup();

      await create();

      expect(startArguments()).not.toContain('--user');
    });

    it('mounts nothing but the login directory, ignoring the mounts sandcastle offers', async () => {
      const loginDirectory = faker.system.directoryPath();
      const offered = faker.system.directoryPath();
      const { create, startArguments } = setup({ settings: { loginDirectory } });

      await create({ mounts: [{ hostPath: offered, sandboxPath: offered }] });

      const args = startArguments();
      expect(args.filter((arg) => arg === '-v' || arg === '--mount')).toEqual(['-v']);
      expect(args[args.indexOf('-v') + 1]).toBe(`${loginDirectory}:/home/agent/.codex:z`);
      expect(args.join(' ')).not.toContain(offered);
    });

    it('mounts nothing when there is no login directory', async () => {
      const { create, startArguments } = setup();

      await create();

      expect(startArguments()).not.toContain('-v');
    });

    it("passes sandcastle's environment under a jig identity and home it cannot override", async () => {
      const value = faker.string.alphanumeric(12);
      const { create, startArguments } = setup();

      await create({
        env: { SOME_KEY: value, GIT_AUTHOR_NAME: faker.person.fullName(), HOME: '/root' },
      });

      expect(environmentOf(startArguments())).toEqual({
        SOME_KEY: value,
        GIT_AUTHOR_NAME: 'jig',
        GIT_AUTHOR_EMAIL: 'jig@users.noreply.invalid',
        GIT_COMMITTER_NAME: 'jig',
        GIT_COMMITTER_EMAIL: 'jig@users.noreply.invalid',
        HOME: '/home/agent',
      });
    });

    it('hands sandcastle a provider carrying the settings environment and the sandbox home', () => {
      const env = { [faker.string.alpha(8)]: faker.string.alphanumeric(8) };
      const { clone } = setup({ settings: { env } });

      expect(clone.provider).toMatchObject({ env, sandboxHomedir: '/home/agent' });
    });

    it('rejects without removing anything when the container does not start', async () => {
      const stderr = faker.lorem.sentence();
      const { create, docker } = setup({ failing: { fragment: 'run', stderr } });

      await expect(create()).rejects.toThrow(stderr);

      expect(docker.removeOnExit).not.toHaveBeenCalled();
      expect(docker.remove).not.toHaveBeenCalled();
    });
  });

  describe('preparing the clone', () => {
    it('copies in a bundle of only the run and base branches', async () => {
      const { create, docker, host, settings, bundles } = setup();

      await create();

      expect(bundles).toEqual([
        { repoPath: settings.hostRepoPath, refs: [settings.branch, settings.baseBranch] },
      ]);
      expect(vi.mocked(docker.copyIn).mock.calls[0]).toEqual([
        bundleFile,
        `${host.container}:/tmp/in.bundle`,
      ]);
    });

    it('clones the quoted branches from the filesystem root and drops the remote', async () => {
      const branch = `jig/run/${faker.string.alpha(6)}'s`;
      const baseBranch = faker.string.alpha(8);
      const { create, commandRun } = setup({ settings: { branch, baseBranch } });

      await create();

      const clone = commandRun('git clone');
      expect(clone.slice(0, 3)).toEqual(['exec', '-w', '/']);
      expect(clone.at(-1)).toBe(
        [
          `git clone -q -b ${shellQuote(branch)} /tmp/in.bundle /home/agent/workspace`,
          `git -C /home/agent/workspace branch -q ${shellQuote(baseBranch)} ${shellQuote(`origin/${baseBranch}`)}`,
          'git -C /home/agent/workspace remote remove origin',
          'rm -f /tmp/in.bundle',
        ].join(' && '),
      );
    });

    it("writes the repository's and the configured excludes into the clone through stdin", async () => {
      const repoPath = faker.system.directoryPath();
      const configured = faker.system.filePath();
      const local = faker.lorem.word();
      const global = faker.lorem.word();
      const { create, commandRun, stdinOf } = setup({
        settings: { hostRepoPath: repoPath },
        configuredExcludesFile: `${configured}\n`,
        files: { [path.join(repoPath, '.git', 'info', 'exclude')]: local, [configured]: global },
      });

      await create();

      expect(commandRun('info/exclude')).toEqual([
        'exec',
        '-i',
        '-w',
        '/home/agent/workspace',
        expect.any(String),
        'sh',
        '-c',
        'cat > .git/info/exclude',
      ]);
      expect(stdinOf('info/exclude')).toBe(`${local}\n${global}`);
    });

    it("falls back to git's default excludes file in the home directory and skips missing files", async () => {
      const homeDirectory = faker.system.directoryPath();
      const global = faker.lorem.word();
      const { create, stdinOf } = setup({
        homeDirectory,
        files: { [path.join(homeDirectory, '.config', 'git', 'ignore')]: global },
      });

      await create();

      expect(stdinOf('info/exclude')).toBe(global);
    });

    it.each(['git clone', 'info/exclude'])(
      'removes the container when the %s command fails',
      async (fragment) => {
        const { create, docker, host, cancelRemoveOnExit } = setup({
          failing: { fragment, stderr: faker.lorem.word() },
        });

        await expect(create()).rejects.toThrow();

        expect(cancelRemoveOnExit).toHaveBeenCalledOnce();
        expect(docker.remove).toHaveBeenCalledWith(host.container);
      },
    );

    it('removes the container when the bundle cannot be copied in', async () => {
      const failure = new Error(faker.lorem.sentence());
      const { create, docker, host } = setup();
      vi.mocked(docker.copyIn).mockRejectedValueOnce(failure);

      await expect(create()).rejects.toBe(failure);

      expect(docker.remove).toHaveBeenCalledWith(host.container);
    });

    it('keeps the container of a prepared clone until it is closed', async () => {
      const { create, docker, host, cancelRemoveOnExit } = setup();

      const handle = await create();

      expect(docker.removeOnExit).toHaveBeenCalledWith(host.container);
      expect(docker.remove).not.toHaveBeenCalled();
      await handle.close();
      expect(cancelRemoveOnExit).toHaveBeenCalledOnce();
      expect(docker.remove).toHaveBeenCalledWith(host.container);
    });
  });

  describe('the sandbox handle', () => {
    it('runs commands in the clone, feeding lines and stdin through', async () => {
      const { create, docker, host } = setup();
      const handle = await create();
      const onLine = vi.fn();
      const stdin = faker.lorem.sentence();
      const command = faker.word.verb();

      await handle.exec(command, { onLine, stdin });

      expect(vi.mocked(docker.run).mock.lastCall).toEqual([
        ['exec', '-i', '-w', handle.worktreePath, host.container, 'sh', '-c', command],
        { onLine, stdin },
      ]);
      expect(handle.worktreePath).toBe('/home/agent/workspace');
    });

    it('runs a command where sandcastle asks, with sudo, keeping stdin closed when it has none', async () => {
      const { create, docker } = setup();
      const handle = await create();
      const cwd = faker.system.directoryPath();
      const command = faker.word.verb();

      await handle.exec(command, { cwd, sudo: true });

      const [args] = vi.mocked(docker.run).mock.lastCall ?? [];
      expect(args).not.toContain('-i');
      expect(args?.slice(1, 3)).toEqual(['-w', cwd]);
      expect(args?.at(-1)).toBe(`sudo ${command}`);
    });

    it('copies a file into the container', async () => {
      const { create, docker, host } = setup();
      const handle = await create();
      const hostFile = faker.system.filePath();
      const sandboxFile = faker.system.filePath();

      await handle.copyFileIn(hostFile, sandboxFile);

      expect(vi.mocked(docker.copyIn).mock.lastCall).toEqual([
        hostFile,
        `${host.container}:${sandboxFile}`,
      ]);
    });

    it('copies a file out for sandcastle under the default limit, whatever limit copyOut has', async () => {
      const bytes = Buffer.from(faker.string.alphanumeric(16));
      const { create, written } = setup({ settings: { copyLimitBytes: 1 }, streamed: [bytes] });
      const handle = await create();
      const hostFile = faker.system.filePath();

      await handle.copyFileOut(faker.system.filePath(), hostFile);

      expect(written.get(hostFile)).toEqual(bytes);
    });

    it('rejects a file copy for sandcastle that fails', async () => {
      const { create } = setup({ streamExitCode: 1 });
      const handle = await create();

      await expect(
        handle.copyFileOut(faker.system.filePath(), faker.system.filePath()),
      ).rejects.toBeInstanceOf(GitCommandFailed);
    });
  });

  describe('copyOut', () => {
    it('streams the file with cat from the workspace into a new host file', async () => {
      const bytes = [Buffer.from(faker.string.alphanumeric(8)), Buffer.from(faker.lorem.word())];
      const { clone, docker, host, written } = setup({ streamed: bytes });
      const sandboxPath = faker.system.filePath();
      const hostPath = faker.system.filePath();

      (await clone.copyOut(sandboxPath, hostPath)).unwrap();

      expect(written.get(hostPath)).toEqual(Buffer.concat(bytes));
      expect(vi.mocked(docker.stream).mock.lastCall?.[0]).toEqual([
        'exec',
        '-w',
        '/home/agent/workspace',
        host.container,
        'cat',
        '--',
        sandboxPath,
      ]);
    });

    it('copies a file exactly at the limit', async () => {
      const { clone, written } = setup({
        settings: { copyLimitBytes: 64 },
        streamed: [Buffer.alloc(32), Buffer.alloc(32)],
      });
      const hostPath = faker.system.filePath();

      (await clone.copyOut(faker.system.filePath(), hostPath)).unwrap();

      expect(written.get(hostPath)).toHaveLength(64);
    });

    it('stops once the chunks together pass the limit and removes the partial file', async () => {
      const { clone, written } = setup({
        settings: { copyLimitBytes: 40 },
        streamed: [Buffer.alloc(32), Buffer.alloc(32)],
      });
      const hostPath = faker.system.filePath();

      const copied = await clone.copyOut(faker.system.filePath(), hostPath);

      expect(copied.isErr() && copied.error).toBeInstanceOf(GitCommandFailed);
      expect(copied.isErr() && copied.error.output).toContain('40 bytes');
      expect(written.has(hostPath)).toBe(false);
    });

    it('reports a copy the sandbox could not read and removes what it wrote', async () => {
      const { clone, written, host } = setup({
        streamed: [Buffer.from(faker.lorem.word())],
        streamExitCode: 2,
      });
      const sandboxPath = faker.system.filePath();
      const hostPath = faker.system.filePath();

      const copied = await clone.copyOut(sandboxPath, hostPath);

      expect(copied.isErr() && copied.error).toBeInstanceOf(GitCommandFailed);
      expect(copied.isErr() && copied.error.output).toBe('cat exited with 2');
      expect(copied.isErr() && copied.error.command).toBe(
        `docker exec ${host.container} cat -- ${sandboxPath}`,
      );
      expect(written.has(hostPath)).toBe(false);
    });

    it('reports the failed write rather than the exit code when both go wrong', async () => {
      const { clone } = setup({
        settings: { copyLimitBytes: 1 },
        streamed: [Buffer.alloc(2)],
        streamExitCode: 1,
      });

      const copied = await clone.copyOut(faker.system.filePath(), faker.system.filePath());

      expect(copied.isErr() && copied.error.output).toContain('1 bytes');
    });

    it('refuses to copy over a file that already exists and leaves it in place', async () => {
      const hostPath = faker.system.filePath();
      const original = Buffer.from(faker.lorem.sentence());
      const { clone, written, host } = setup({
        streamed: [Buffer.from(faker.lorem.word())],
        existing: { [hostPath]: original },
      });

      const copied = await clone.copyOut(faker.system.filePath(), hostPath);

      expect(copied.isErr() && copied.error).toBeInstanceOf(GitCommandFailed);
      expect(written.get(hostPath)).toEqual(original);
      expect(host.removeFile).not.toHaveBeenCalled();
    });
  });

  describe('stage', () => {
    it('copies the file into a directory beside the clone and answers where it is', async () => {
      const { clone, docker, host } = setup();
      const name = `${faker.lorem.slug()}.log`;
      const hostPath = `${faker.system.directoryPath()}/${name}`;

      const staged = (await clone.stage(hostPath)).unwrap();

      expect(staged.endsWith(`/${name}`)).toBe(true);
      expect(staged.startsWith('/home/agent/workspace/')).toBe(false);
      expect(vi.mocked(docker.run).mock.lastCall?.[0].at(-1)).toContain(
        staged.slice(0, -name.length - 1),
      );
      expect(vi.mocked(docker.copyIn).mock.lastCall).toEqual([
        hostPath,
        `${host.container}:${staged}`,
      ]);
    });

    it('reports a file the sandbox did not take', async () => {
      const { clone, docker } = setup();
      vi.mocked(docker.copyIn).mockRejectedValueOnce(new Error(faker.lorem.sentence()));

      const staged = await clone.stage(faker.system.filePath());

      expect(staged.isErr() && staged.error).toBeInstanceOf(FileNotStaged);
    });

    it('copies nothing when the staging directory cannot be made', async () => {
      const { clone, docker } = setup({
        failing: { fragment: 'mkdir', stderr: faker.lorem.word() },
      });

      const staged = await clone.stage(faker.system.filePath());

      expect(staged.isErr() && staged.error).toBeInstanceOf(FileNotStaged);
      expect(docker.copyIn).not.toHaveBeenCalled();
    });
  });

  it('quotes an argument so a shell reads it as one literal word', () => {
    const word = faker.lorem.word();

    expect(shellQuote(`it's $HOME ${word}`)).toBe(`'it'\\''s $HOME ${word}'`);
  });

  function setup(
    input: {
      settings?: Partial<PrivateCloneSettings & { hostRepoPath: string }>;
      user?: { uid: number; gid: number };
      homeDirectory?: string;
      configuredExcludesFile?: string;
      files?: Record<string, string>;
      existing?: Record<string, Buffer>;
      failing?: { fragment: string; stderr: string };
      streamed?: Buffer[];
      streamExitCode?: number;
    } = {},
  ) {
    const { hostRepoPath = faker.system.directoryPath(), ...cloneSettings } = input.settings ?? {};
    const settings = {
      imageName: `sandcastle:${faker.word.noun()}`,
      branch: `jig/run/${faker.string.alpha({ length: 8, casing: 'lower' })}`,
      baseBranch: faker.string.alpha(8),
      ...cloneSettings,
      hostRepoPath,
    };
    const stdins: { command: string; stdin?: string }[] = [];
    const bundles: { repoPath: string; refs: string[] }[] = [];
    const written = new Map<string, Buffer>(Object.entries(input.existing ?? {}));
    const cancelRemoveOnExit = vi.fn();
    const docker: DockerCli = {
      run: vi.fn<DockerCli['run']>(async (args, options) => {
        const command = args.at(-1) ?? '';
        stdins.push({ command, stdin: options?.stdin });
        const subject = args[0] === 'run' ? 'run' : command;
        const failed = input.failing !== undefined && subject.includes(input.failing.fragment);
        return {
          exitCode: failed ? 1 : 0,
          stdout: '',
          stderr: failed ? `${input.failing?.stderr}\n` : '',
        };
      }),
      copyIn: vi.fn<DockerCli['copyIn']>(async () => undefined),
      stream: vi.fn<DockerCli['stream']>(() => ({
        stdout: Readable.from(input.streamed ?? []),
        finished: Promise.resolve(input.streamExitCode ?? 0),
      })),
      remove: vi.fn<DockerCli['remove']>(async () => undefined),
      removeOnExit: vi.fn<DockerCli['removeOnExit']>(() => cancelRemoveOnExit),
    };
    const host: PrivateCloneHost = {
      docker,
      container: `jig-sandbox-${faker.string.uuid()}`,
      user: input.user,
      homeDirectory: input.homeDirectory ?? faker.system.directoryPath(),
      withBundle: async (repoPath, refs, use) => {
        bundles.push({ repoPath, refs });
        await use(bundleFile);
      },
      configuredExcludesFile: async () => input.configuredExcludesFile ?? '',
      readFileIfPresent: (file) => input.files?.[file],
      createFile: (file) => inMemoryFile(written, file),
      removeFile: vi.fn<PrivateCloneHost['removeFile']>(async (file) => {
        written.delete(file);
      }),
    };
    const clone = privateClone(settings, host);
    const create = ({
      mounts = [],
      env = {},
    }: {
      mounts?: { hostPath: string; sandboxPath: string }[];
      env?: Record<string, string>;
    } = {}) =>
      clone.create({ worktreePath: faker.system.directoryPath(), hostRepoPath, mounts, env });
    const startArguments = () => vi.mocked(docker.run).mock.calls[0][0];
    const commandRun = (fragment: string) =>
      vi.mocked(docker.run).mock.calls.find(([args]) => args.at(-1)?.includes(fragment))?.[0] ??
      panic(`no docker command containing ${fragment}`);
    const stdinOf = (fragment: string) =>
      stdins.find((entry) => entry.command.includes(fragment))?.stdin;
    return {
      clone,
      create,
      docker,
      host,
      settings,
      bundles,
      written,
      cancelRemoveOnExit,
      startArguments,
      commandRun,
      stdinOf,
    };
  }
});

/** The path the fake host hands over as the bundle it created. */
const bundleFile = '/tmp/jig-bundle-fake/in.bundle';

function environmentOf(args: string[]): Record<string, string> {
  return Object.fromEntries(
    args.flatMap((arg, index) => {
      if (args[index - 1] !== '-e') return [];
      const separator = arg.indexOf('=');
      return [[arg.slice(0, separator), arg.slice(separator + 1)]];
    }),
  );
}

/** A new file in `files`, refused with `EEXIST` like `createWriteStream(…, { flags: 'wx' })`. */
function inMemoryFile(files: Map<string, Buffer>, file: string): Writable {
  const alreadyThere = files.has(file);
  return new Writable({
    construct(done) {
      if (alreadyThere) {
        done(
          Object.assign(new Error(`EEXIST: file already exists, open '${file}'`), {
            code: 'EEXIST',
          }),
        );
        return;
      }
      files.set(file, Buffer.alloc(0));
      done();
    },
    write(chunk: Buffer, _encoding, done) {
      files.set(file, Buffer.concat([files.get(file) ?? Buffer.alloc(0), chunk]));
      done();
    },
  });
}
