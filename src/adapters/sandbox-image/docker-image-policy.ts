import { Result } from 'better-result';
import { z } from 'zod';

import { ImageBuildFailed, type ImageBuildSpec } from '../../ports/sandbox-images.js';

/** What `docker` left behind; `exitCode` is undefined when the process never started, e.g. docker is not installed. */
export interface DockerOutcome {
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  all?: string;
  shortMessage?: string;
}

export type BuildCache = 'gha';

/** An image's labels, `undefined` when docker says the image is not there, or why docker could not say. */
export function classifyInspect(
  image: string,
  outcome: DockerOutcome,
): Result<Record<string, string> | undefined, ImageBuildFailed> {
  if (outcome.exitCode === 0) return parseLabels(image, outcome.stdout ?? '');
  if (!didNotStart(outcome) && NO_SUCH_IMAGE.test(outcome.stderr ?? ''))
    return Result.ok(undefined);
  const output = dockerFailure(outcome);
  return Result.err(
    new ImageBuildFailed({ message: `Could not ask docker about ${image}: ${output}`, output }),
  );
}

function parseLabels(
  image: string,
  stdout: string,
): Result<Record<string, string>, ImageBuildFailed> {
  const unreadableLabels = (): ImageBuildFailed =>
    new ImageBuildFailed({
      message: `Docker returned labels for ${image} that jig cannot read: ${stdout}`,
      output: stdout,
    });
  return Result.try({ try: (): unknown => JSON.parse(stdout), catch: unreadableLabels }).andThen(
    (json) => {
      const labels = imageLabelsSchema.safeParse(json);
      return labels.success ? Result.ok(labels.data ?? {}) : Result.err(unreadableLabels());
    },
  );
}

/** `docker image inspect` prints `null` for an image built without labels. */
const imageLabelsSchema = z.record(z.string()).nullable();

function didNotStart(outcome: DockerOutcome): boolean {
  return outcome.exitCode === undefined;
}

/** `docker image inspect` of an image that is not there; any other failure is docker's. */
const NO_SUCH_IMAGE = /no such (image|object)/i;

/** Docker's own words, or execa's account of why docker did not run at all. */
function dockerFailure(outcome: DockerOutcome): string {
  return (didNotStart(outcome) ? outcome.shortMessage : outcome.stderr)?.trim() ?? '';
}

/** A finished `docker build`: done on exit zero, otherwise why, with the end of its output. */
export function classifyBuild(tag: string, outcome: DockerOutcome): Result<void, ImageBuildFailed> {
  if (outcome.exitCode === 0) return Result.ok();
  const output = didNotStart(outcome)
    ? dockerFailure(outcome)
    : (outcome.all ?? '').split('\n').slice(-FAILED_BUILD_OUTPUT_LINES).join('\n');
  return Result.err(
    new ImageBuildFailed({ message: `Building ${tag} failed:\n${output}`, output }),
  );
}

/** How many lines of a failed build's output the error carries. */
const FAILED_BUILD_OUTPUT_LINES = 30;

export function dockerBuildArguments(spec: ImageBuildSpec, cache?: BuildCache): string[] {
  return [
    ...builderArguments(spec.tag, cache),
    '-t',
    spec.tag,
    ...flags('--build-arg', spec.buildArgs),
    ...flags('--label', spec.labels ?? {}),
    spec.dockerfile === undefined ? (spec.contextDirectory ?? '.') : '-',
  ];
}

/** `gha` shares layers between CI jobs through GitHub Actions' cache, which needs buildx. */
function builderArguments(tag: string, cache: BuildCache | undefined): string[] {
  if (cache !== 'gha') return ['build'];
  const scope = tag.replace(/[^a-zA-Z0-9-]/g, '-');
  return [
    'buildx',
    'build',
    '--load',
    '--cache-from',
    `type=gha,scope=${scope}`,
    '--cache-to',
    `type=gha,mode=max,scope=${scope}`,
  ];
}

function flags(flag: string, values: Record<string, string | number>): string[] {
  return Object.entries(values).flatMap(([name, value]) => [flag, `${name}=${value}`]);
}
