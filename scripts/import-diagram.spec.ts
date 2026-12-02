import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { type Edge, pullRequestDiagram } from './import-diagram.js';

describe('pullRequestDiagram', () => {
  it('draws only the production edges and counts the specs whose imports changed', () => {
    const [importer, imported, removedImporter] = productionModules(3);
    const spec = aSpecModule();
    const { diagram } = setup({
      added: [
        [importer, imported],
        [spec, imported],
      ],
      removed: [[removedImporter, imported]],
    });

    expect(diagram.modules).toEqual([importer, imported, removedImporter].map(label).sort());
    expect(diagram.legend).toEqual({ added: 1, removed: 1 });
    expect(diagram.specCount).toBe(1);
  });

  it('leaves out an edge whose imported module is a test helper', () => {
    const [importer, imported] = productionModules(2);
    const helper = `tests/support/${faker.string.alpha({ length: 10, casing: 'lower' })}.ts`;
    const { diagram } = setup({
      added: [
        [importer, imported],
        [importer, helper],
      ],
      removed: [],
    });

    expect(diagram.modules).toEqual([importer, imported].map(label).sort());
    expect(diagram.legend).toEqual({ added: 1, removed: 0 });
  });

  it('counts a spec once when its imports were both added and removed', () => {
    const [importer, imported, other] = productionModules(3);
    const [spec, otherSpec] = [aSpecModule(), aSpecModule()];
    const { diagram } = setup({
      added: [
        [importer, imported],
        [spec, imported],
        [otherSpec, other],
      ],
      removed: [[spec, other]],
    });

    expect(diagram.specCount).toBe(2);
  });

  it('prints only the spec count when no production import changed', () => {
    const [imported] = productionModules(1);
    const { output } = setup({ added: [[aSpecModule(), imported]], removed: [] });

    expect(output?.split('\n')).toHaveLength(1);
    expect(specCountOf(output ?? '')).toBe(1);
  });

  it('prints nothing when no internal import changed', () => {
    const { output } = setup({ added: [], removed: [] });

    expect(output).toBeUndefined();
  });

  function setup(input: { added: Edge[]; removed: Edge[] }) {
    const output = pullRequestDiagram(input.added, input.removed);
    return { output, diagram: parsed(output ?? '') };
  }
});

function productionModules(count: number): string[] {
  return faker.helpers
    .uniqueArray(() => faker.string.alpha({ length: 12, casing: 'lower' }), count)
    .map((name) => `src/${name}.ts`);
}

function aSpecModule(): string {
  return `src/${faker.string.alpha({ length: 12, casing: 'lower' })}.spec.ts`;
}

function label(module: string): string {
  return module.slice('src/'.length);
}

function parsed(output: string) {
  const [, added, removed] = /^(\d+) added .* (\d+) removed/.exec(output) ?? [];
  const modules = [...output.matchAll(/^ {2}m\d+\["(.+)"\]$/gm)].map(([, module]) => module);
  return {
    modules: modules.sort(),
    legend: { added: Number(added), removed: Number(removed) },
    specCount: specCountOf(output),
  };
}

function specCountOf(output: string): number {
  return Number(/^(\d+) specs? changed/m.exec(output)?.[1]);
}
