import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { SandboxPreparationInvalid } from '../../ports/agent-session.js';
import {
  agentLayerDockerfile,
  BASE_DOCKERFILE,
  imageLabels,
  imageStamp,
  recipeHash,
  withToolchain,
} from './image-recipe.js';

describe('image recipe', () => {
  const [toolchainStart, toolchainEnd] = toolchainMarkers();

  it("puts the project's toolchain between the markers and leaves the rest alone", () => {
    const toolchain = `RUN apt-get install -y ${faker.word.noun()}`;

    const filled = withToolchain(BASE_DOCKERFILE, toolchain).unwrap();

    expect(filled).toContain(`${toolchainStart}\n${toolchain}\n${toolchainEnd}`);
    expect(filled.replace(`${toolchain}\n`, '')).toBe(BASE_DOCKERFILE);
  });

  it('replaces an earlier toolchain instead of appending to it', () => {
    const first = `RUN echo ${faker.string.uuid()}`;
    const second = `RUN echo ${faker.string.uuid()}`;

    const filled = withToolchain(withToolchain(BASE_DOCKERFILE, first).unwrap(), second).unwrap();

    expect(filled).toContain(second);
    expect(filled).not.toContain(first);
  });

  it('refuses a Dockerfile without both toolchain markers in order', () => {
    const toolchain = `RUN ${faker.word.verb()}`;

    for (const dockerfile of [
      `FROM node:22`,
      `FROM node:22\n${toolchainStart}\n`,
      `FROM node:22\n${toolchainEnd}\n`,
      `FROM node:22\n${toolchainEnd}\n${toolchainStart}\n`,
    ]) {
      const result = withToolchain(dockerfile, toolchain);
      expect(result.isErr() && result.error).toBeInstanceOf(SandboxPreparationInvalid);
    }
  });

  it('trims the toolchain, and leaves the markers adjacent for an empty one', () => {
    const toolchain = `RUN ${faker.word.verb()}`;

    expect(withToolchain(BASE_DOCKERFILE, `\n  ${toolchain}  \n`).unwrap()).toContain(
      `${toolchainStart}\n${toolchain}\n${toolchainEnd}`,
    );
    expect(withToolchain(BASE_DOCKERFILE, '  \n').unwrap()).toBe(BASE_DOCKERFILE);
  });

  it('installs each agent at its exact version on top of the base image', () => {
    const base = `sandcastle:${faker.word.noun()}-base`;
    const version = faker.system.semver();

    const layer = agentLayerDockerfile(base, [
      { name: 'claude', npmPackage: '@anthropic-ai/claude-code', version },
    ]);

    expect(layer.split('\n')[0]).toBe(`FROM ${base}`);
    expect(layer).toContain(`@anthropic-ai/claude-code@${version}`);
  });

  it('installs every agent in one npm install', () => {
    const agents = someAgents();

    const install = agentLayerDockerfile(faker.word.noun(), agents)
      .split('\n')
      .find((line) => line.includes('npm install'));

    expect(install).toContain(
      agents.map((agent) => `${agent.npmPackage}@${agent.version}`).join(' '),
    );
  });

  it('labels the image the same whatever order the agents come in', () => {
    const [opencode, claude] = someAgents();
    const dockerfileHash = faker.string.hexadecimal({ length: 16, casing: 'lower', prefix: '' });
    const agentVersions = { opencode: opencode.version, claude: claude.version };

    const labels = imageLabels({ dockerfileHash, agents: ['opencode', 'claude'], agentVersions });

    expect(imageLabels({ dockerfileHash, agents: ['claude', 'opencode'], agentVersions })).toEqual(
      labels,
    );
    expect(Object.values(labels)).toEqual(
      expect.arrayContaining([
        dockerfileHash,
        'claude,opencode',
        `claude=${claude.version},opencode=${opencode.version}`,
      ]),
    );
  });

  it('reads back what it labelled the image with', () => {
    const stamp = {
      dockerfileHash: faker.string.hexadecimal({ length: 16 }),
      agents: ['claude', 'opencode'],
      agentVersions: { claude: faker.system.semver(), opencode: faker.system.semver() },
    };

    expect(imageStamp(imageLabels(stamp))).toEqual(stamp);
  });

  it('reads an image without labels as one that installs no agents', () => {
    expect(imageStamp({})).toEqual({ dockerfileHash: undefined, agents: [], agentVersions: {} });
  });

  it('ignores an agent-versions entry without a name or a version', () => {
    const version = faker.system.semver();
    const label = [
      `claude=${version}`,
      faker.word.noun(),
      `${faker.word.noun()}=`,
      `=${faker.system.semver()}`,
    ].join(',');

    expect(imageStamp({ 'jig.agent-versions': label }).agentVersions).toStrictEqual({
      claude: version,
    });
  });

  it('gives a different hash when the Dockerfile or the user it is built for changes', () => {
    const hash = recipeHash(BASE_DOCKERFILE, 501, 20);

    expect(hash).toMatch(/^[0-9a-f]{16}$/);
    expect(recipeHash(BASE_DOCKERFILE, 501, 20)).toBe(hash);
    expect(recipeHash(`${BASE_DOCKERFILE}\n`, 501, 20)).not.toBe(hash);
    expect(recipeHash(BASE_DOCKERFILE, 1001, 20)).not.toBe(hash);
  });
});

function toolchainMarkers() {
  return BASE_DOCKERFILE.split('\n').filter((line) => line.startsWith('# ---'));
}

function someAgents() {
  return [
    { name: 'opencode', npmPackage: 'opencode-ai', version: faker.system.semver() },
    { name: 'claude', npmPackage: '@anthropic-ai/claude-code', version: faker.system.semver() },
  ];
}
