import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { aJigConfig, everyStepOn } from '../../tests/support/builders.js';
import { tempDirectory } from '../../tests/support/temp-directory.js';
import { unwrap } from '../../tests/support/unwrap.js';
import { DOCKERFILE, SANDBOX_DIRECTORY } from '../adapters/sandbox-image/image-recipe.js';
import { RepositoryImageRecipe } from '../adapters/sandbox-image/repository-image-recipe.js';
import { ConfigInvalid } from '../config/errors.js';
import type { AgentName } from '../domain/agent-name.js';
import { SandboxPreparationInvalid } from '../ports/agent-session.js';
import type { OperationLog } from '../ports/observability.js';
import {
  ImageBuildFailed,
  type ImageBuildSpec,
  type SandboxImages,
} from '../ports/sandbox-images.js';
import { type AgentUpdatePolicy, ensureSandboxImage } from './sandbox-image.js';

class FakeSandboxImages implements SandboxImages {
  readonly built: ImageBuildSpec[] = [];
  private readonly images = new Map<string, Record<string, string>>();

  failNextBuild: ImageBuildFailed | undefined;

  async labels(tag: string) {
    return Result.ok(this.images.get(tag));
  }

  async build(spec: ImageBuildSpec) {
    if (this.failNextBuild) return Result.err(this.failNextBuild);
    this.built.push(spec);
    this.images.set(spec.tag, spec.labels ?? {});
    return Result.ok();
  }

  add(tag: string, labels: Record<string, string>) {
    this.images.set(tag, labels);
  }

  forget() {
    this.built.length = 0;
  }

  remove(tag: string) {
    this.images.delete(tag);
  }
}

describe('ensureSandboxImage', () => {
  it('refuses to build until every step has an agent', async () => {
    const { ensure, images } = await setup({ withoutAgents: true });

    const result = await ensure();

    expect(result.isErr() && result.error).toBeInstanceOf(ConfigInvalid);
    expect(images.built).toHaveLength(0);
  });

  it('builds the base image and the agent layer when there is no image yet', async () => {
    const { ensure, images, recipe } = await setup({});

    await ensure();

    expect(images.built.map((spec) => spec.tag)).toEqual([recipe.baseImage, recipe.image]);
  });

  it('rebuilds the base image and the agent layer when the Dockerfile changed', async () => {
    const { ensure, images, recipe, writeDockerfile } = await setup({
      installed: { claude: version() },
    });

    await writeDockerfile(faker.lorem.lines(3));
    await ensure();

    expect(images.built.map((spec) => spec.tag)).toEqual([recipe.baseImage, recipe.image]);
  });

  it('rebuilds only the agent layer with a newer release when updates are automatic', async () => {
    const newer = version();
    const { ensure, images, recipe, builtAgentVersions } = await setup({
      installed: { claude: version() },
      latest: { claude: newer },
      agentUpdates: 'auto',
    });

    await ensure();

    expect(images.built.map((spec) => spec.tag)).toEqual([recipe.image]);
    expect(builtAgentVersions()).toEqual({ claude: newer });
  });

  it('builds nothing when the Dockerfile, agents and versions all match', async () => {
    const { ensure, images } = await setup({ providers: ['claude', 'opencode'] });
    await ensure();
    images.forget();

    await ensure();

    expect(images.built).toEqual([]);
  });

  it('rebuilds a base image that went missing when only the agents changed', async () => {
    const { ensure, images, recipe } = await setup({
      installed: { claude: version() },
      latest: { claude: version() },
      agentUpdates: 'auto',
    });
    images.remove(recipe.baseImage);

    await ensure();

    expect(images.built.map((spec) => spec.tag)).toEqual([recipe.baseImage, recipe.image]);
  });

  it('keeps the installed agent when updates are not automatic', async () => {
    const { ensure, images } = await setup({
      installed: { claude: version() },
      latest: { claude: version() },
      agentUpdates: faker.helpers.arrayElement<AgentUpdatePolicy>(['warn', 'off']),
    });

    await ensure();

    expect(images.built).toEqual([]);
  });

  it('warns about a newer release when updates are only reported', async () => {
    const newer = version();
    const { ensure, log } = await setup({
      installed: { claude: version() },
      latest: { claude: newer },
      agentUpdates: 'warn',
    });

    await ensure();

    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining(newer));
  });

  it.each<QuietCase>([
    { case: 'a pinned agent', pinned: true, policy: 'warn', registry: 'newer', installed: true },
    {
      case: 'automatic updates',
      pinned: false,
      policy: 'auto',
      registry: 'newer',
      installed: true,
    },
    {
      case: 'updates turned off',
      pinned: false,
      policy: 'off',
      registry: 'newer',
      installed: true,
    },
    {
      case: 'an unknown latest release',
      pinned: false,
      policy: 'warn',
      registry: 'unreachable',
      installed: true,
    },
    {
      case: 'nothing installed',
      pinned: false,
      policy: 'warn',
      registry: 'newer',
      installed: false,
    },
    {
      case: 'the latest release already installed',
      pinned: false,
      policy: 'warn',
      registry: 'installed',
      installed: true,
    },
  ])('does not warn about a newer release for $case', async (input) => {
    const current = version();
    const { ensure, log } = await setup({
      installed: input.installed ? { claude: current } : undefined,
      pins: input.pinned ? { claude: version() } : {},
      latest: { claude: input.registry === 'installed' ? current : `${current}-next` },
      registryUnreachable: input.registry === 'unreachable',
      agentUpdates: input.policy,
    });

    await ensure();

    expect(log.warn).not.toHaveBeenCalled();
  });

  it('names only the agents whose version changes as the reason to rebuild', async () => {
    const claudeVersion = version();
    const opencodeVersion = version();
    const newer = `${claudeVersion}-next`;
    const { ensure, images, recipe, log } = await setup({
      providers: ['claude', 'opencode'],
      installed: { claude: claudeVersion, opencode: opencodeVersion },
      latest: { claude: newer, opencode: opencodeVersion },
      agentUpdates: 'auto',
    });

    await ensure();

    const reason = String(log.info.mock.lastCall?.[0]);
    expect(images.built.map((spec) => spec.tag)).toEqual([recipe.image]);
    expect(reason).toContain(claudeVersion);
    expect(reason).toContain(newer);
    expect(reason).not.toContain('opencode');
  });

  it('installs a pinned version whatever the latest release and the policy', async () => {
    const pinned = version();
    const { ensure, builtAgentVersions } = await setup({
      installed: { claude: version() },
      pins: { claude: pinned },
      latest: { claude: version() },
      agentUpdates: faker.helpers.arrayElement<AgentUpdatePolicy>(['auto', 'warn', 'off']),
    });

    await ensure();

    expect(builtAgentVersions()).toEqual({ claude: pinned });
  });

  it('rebuilds the agent layer when the config starts using another agent', async () => {
    const current = version();
    const opencode = version();
    const { ensure, images, recipe, builtAgentVersions } = await setup({
      providers: ['claude', 'opencode'],
      installed: { claude: current },
      latest: { claude: current, opencode },
    });

    await ensure();

    expect(images.built.map((spec) => spec.tag)).toEqual([recipe.image]);
    expect(builtAgentVersions()).toEqual({ claude: current, opencode });
  });

  it('keeps what is installed when the registry could not be reached', async () => {
    const { ensure, images } = await setup({
      installed: { claude: version() },
      registryUnreachable: true,
      agentUpdates: 'auto',
    });

    await ensure();

    expect(images.built).toEqual([]);
  });

  it('installs the latest release when nothing is installed yet, even if updates are reported', async () => {
    const latest = version();
    const { ensure, builtAgentVersions } = await setup({
      latest: { claude: latest },
      agentUpdates: 'warn',
    });

    await ensure();

    expect(builtAgentVersions()).toEqual({ claude: latest });
  });

  it('asks npm for its latest tag when no version is known', async () => {
    const { ensure, builtAgentVersions } = await setup({
      registryUnreachable: true,
      agentUpdates: faker.helpers.arrayElement<AgentUpdatePolicy>(['auto', 'warn', 'off']),
    });

    await ensure();

    expect(builtAgentVersions()).toEqual({ claude: 'latest' });
  });

  it("builds both layers with the recipe's build arguments", async () => {
    const { ensure, images, recipe } = await setup({});

    await ensure();

    const { buildArgs } = unwrap(await recipe.base());
    expect(images.built.map((spec) => spec.buildArgs)).toEqual([buildArgs, buildArgs]);
  });

  it('does not ask the registry when agent updates are off, unless asked to pull agents', async () => {
    const { ensure, lookups } = await setup({ agentUpdates: 'off' });

    await ensure();
    expect(lookups()).toBe(0);

    await ensure({ pullAgents: true });
    expect(lookups()).toBe(1);
  });

  it('builds nothing when the repository has no sandbox Dockerfile', async () => {
    const { ensure, images, removeDockerfile } = await setup({});
    await removeDockerfile();

    const result = await ensure();

    expect(result.isErr() && result.error).toBeInstanceOf(SandboxPreparationInvalid);
    expect(images.built).toEqual([]);
  });

  it('reports a failed build with its output', async () => {
    const { ensure, images } = await setup({});
    const failure = new ImageBuildFailed({
      message: faker.lorem.sentence(),
      output: faker.lorem.lines(2),
    });
    images.failNextBuild = failure;

    const result = await ensure();

    expect(result.isErr() && result.error).toBe(failure);
  });

  it('uses an image named in the config as it is', async () => {
    const sandboxImage = faker.word.noun();
    const { ensure, images } = await setup({ sandboxImage });

    expect((await ensure()).unwrap()).toBe(sandboxImage);
    expect(images.built).toEqual([]);
  });

  async function setup(input: {
    withoutAgents?: boolean;
    sandboxImage?: string;
    providers?: AgentName[];
    pins?: Partial<Record<AgentName, string>>;
    installed?: Record<string, string>;
    latest?: Partial<Record<AgentName, string>>;
    registryUnreachable?: boolean;
    agentUpdates?: AgentUpdatePolicy;
  }) {
    const repoRoot = await tempDirectory('jig-image-');
    const writeDockerfile = async (contents: string) => {
      await mkdir(path.join(repoRoot, SANDBOX_DIRECTORY), { recursive: true });
      await writeFile(path.join(repoRoot, SANDBOX_DIRECTORY, DOCKERFILE), contents);
    };
    await writeDockerfile(faker.lorem.lines(3));
    const removeDockerfile = () => rm(path.join(repoRoot, SANDBOX_DIRECTORY, DOCKERFILE));
    const [planner = 'claude', reviewer = planner] = input.providers ?? [];
    const loaded = aJigConfig();
    const config = {
      ...loaded,
      ...(input.withoutAgents
        ? {}
        : { ...everyStepOn({ provider: planner }), reviewer: { provider: reviewer } }),
      agents: input.pins ?? {},
      sandboxImage: input.sandboxImage,
      agentUpdates: input.agentUpdates ?? loaded.agentUpdates,
    };
    const images = new FakeSandboxImages();
    const recipe = new RepositoryImageRecipe(repoRoot, config);
    if (input.installed) {
      images.add(recipe.baseImage, {});
      images.add(
        recipe.image,
        recipe.labelsFor({
          dockerfileHash: unwrap(await recipe.base()).dockerfileHash,
          agents: Object.keys(input.installed),
          agentVersions: input.installed,
        }),
      );
    }
    const latestByPackage = Object.fromEntries(
      [planner, reviewer].map((name) => [
        recipe.agentPackage(name),
        input.latest?.[name] ?? version(),
      ]),
    );
    const log = mock<OperationLog>();
    let lookups = 0;
    const ensure = (options: { pullAgents?: boolean } = {}) =>
      ensureSandboxImage(
        {
          config,
          images,
          recipe,
          latestVersions: async (packages) => {
            lookups++;
            if (input.registryUnreachable) return {};
            return Object.fromEntries(
              packages.map((npmPackage) => [npmPackage, latestByPackage[npmPackage]]),
            );
          },
          log,
        },
        options,
      );
    const builtAgentVersions = () =>
      recipe.stampOf(images.built.at(-1)?.labels ?? {}).agentVersions;
    return {
      ensure,
      images,
      recipe,
      log,
      writeDockerfile,
      removeDockerfile,
      builtAgentVersions,
      lookups: () => lookups,
    };
  }
});

interface QuietCase {
  case: string;
  pinned: boolean;
  policy: AgentUpdatePolicy;
  registry: 'newer' | 'installed' | 'unreachable';
  installed: boolean;
}

function version() {
  return faker.system.semver();
}
