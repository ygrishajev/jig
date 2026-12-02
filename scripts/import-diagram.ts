export type Edge = readonly [importer: string, imported: string];

/** Specs and shared test helpers stay out of the pull-request diagram; only their count is shown. */
const testModulePattern = /(?:\.spec\.ts$|^tests\/)/;

export function changedEdges(snapshot: Map<string, Edge>, other: Map<string, Edge>): Edge[] {
  return [...snapshot.entries()]
    .filter(([key]) => !other.has(key))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, edge]) => edge);
}

export function pullRequestDiagram(added: Edge[], removed: Edge[]): string | undefined {
  if (!added.length && !removed.length) return undefined;
  const specCount = specImporterCount(added, removed);
  const productionAdded = added.filter(isProductionEdge);
  const productionRemoved = removed.filter(isProductionEdge);
  if (!productionAdded.length && !productionRemoved.length) return specCount;
  return [mermaid(productionAdded, productionRemoved), '', specCount].join('\n');
}

export function graphvizSource(added: Edge[], removed: Edge[]): string {
  return [
    'digraph imports {',
    'graph [rankdir=LR, pad=0.2, labelloc=t, fontname="Helvetica"];',
    'node [shape=box, style="rounded", fontname="Helvetica"];',
    `label="${legend(added, removed)}";`,
    ...added.map((edge) => dotEdge(edge, 'color="#15803d"')),
    ...removed.map((edge) => dotEdge(edge, 'color="#b91c1c", style=dashed')),
    '}',
  ].join('\n');
}

function specImporterCount(added: Edge[], removed: Edge[]): string {
  const specImporters = new Set(
    [...added, ...removed].map(([importer]) => importer).filter(isTestModule),
  );
  return `${specImporters.size} ${specImporters.size === 1 ? 'spec' : 'specs'} changed internal imports (not shown)`;
}

function isProductionEdge(edge: Edge): boolean {
  return !edge.some(isTestModule);
}

function isTestModule(module: string): boolean {
  return testModulePattern.test(module);
}

function mermaid(added: Edge[], removed: Edge[]): string {
  const edges = [...added, ...removed];
  const modules = [...new Set(edges.flat())].sort();
  const nodes = new Map(modules.map((module, index) => [module, `m${index}`]));
  return [
    legend(added, removed),
    '',
    '```mermaid',
    'flowchart LR',
    ...modules.map((module) => `  ${nodes.get(module)}["${mermaidLabel(module)}"]`),
    ...edges.flatMap(([importer, imported], index) => {
      const isAdded = index < added.length;
      return [
        `  ${nodes.get(importer)} ${isAdded ? '-->' : '-.->'} ${nodes.get(imported)}`,
        `  linkStyle ${index} stroke:${isAdded ? '#15803d' : '#b91c1c'},stroke-width:2px`,
      ];
    }),
    '```',
  ].join('\n');
}

function legend(added: Edge[], removed: Edge[]): string {
  return `${added.length} added (solid green) · ${removed.length} removed (dashed red)`;
}

function mermaidLabel(module: string): string {
  return Array.from(module.slice(4), (char) =>
    /^[a-zA-Z0-9/._-]$/.test(char) ? char : `#${char.codePointAt(0)};`,
  ).join('');
}

function dotEdge([importer, imported]: Edge, style: string): string {
  return `${JSON.stringify(importer.slice(4))} -> ${JSON.stringify(imported.slice(4))} [${style}];`;
}
